import { shortAddress } from './format';
import { claimedTicker } from './identity';
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from './mints';
import { isWithdrawOnly, outsideSideOf, quoteCoin, readPair, withdrawOnlyWhy, type QuoteCoin } from './quotes';
import { EXACT_EXTENSIONS, EXTENSION, TOKEN_2022_NATIVE_MINT, extensionPlain, type MintFacts, type TokenSafety } from './tokenSafety';

/**
 * A pairing coin that is NOT on the list (owner, 2026-12-15: "pair any token with any
 * token"), built from what its own mint says and nothing else. quotes.ts says which side of
 * a pool such a coin is (`outsideSideOf`); this file says whether it can be one at all, and
 * what pairing with it adds to the risks.
 *
 *   - Its name is its own claim: the ticker it gives itself, cleaned for the screen, "fake X"
 *     when it copies a well-known name (identity.ts), else its short address. Wherever it is
 *     named, its whole address is shown too.
 *   - Its amounts must be exact. Every pairing coin's maths is fee-free everywhere (the
 *     price check, the share maths, the swap quote, the transaction checker), so a coin that
 *     keeps back part of every transfer, or uses any extension outside EXACT_EXTENSIONS,
 *     is never a pool's pairing coin here. It can still be the TOKEN of a pool, paired with
 *     a coin that moves exact amounts.
 *   - What its mint keeps (a freeze authority, a mint authority) is its risk line, said
 *     wherever it is chosen and again on the review, like USDC's.
 *
 * Never trusted by a builder: each one reads the coin's mint again on Review and builds it
 * here again (`pairingCoinOf`), and refuses when anything differs from what was shown.
 */

export type PairingCoinRead = { ok: true; coin: QuoteCoin } | { ok: false; reason: string };

/**
 * What a freeze or mint authority on an outside pairing coin does to a pool of it, in one
 * or two plain sentences; null when its mint keeps neither.
 */
export function outsideRisk(symbol: string, facts: Pick<MintFacts, 'freezeAuthority' | 'mintAuthority'>): string | null {
  const lines: string[] = [];
  if (facts.freezeAuthority) {
    lines.push(
      `Whoever holds ${symbol}’s freeze authority (${facts.freezeAuthority}) can freeze any ${symbol} account, including a pool’s own. While a pool’s ${symbol} account is frozen, nobody can take liquidity out of that pool, you included.`,
    );
  }
  if (facts.mintAuthority) {
    lines.push(`Whoever holds ${symbol}’s mint authority (${facts.mintAuthority}) can make more ${symbol} at any time and swap it into a pool for the other coin.`);
  }
  return lines.length ? lines.join(' ') : null;
}

/**
 * The pairing coin for the mint `safety` was read for: its LISTED row when it is listed,
 * else an outside coin from its own mint. Refused, with the reason in plain words, when it
 * was not read, is not a token this site can use, or does not move exact amounts.
 */
export function pairingCoinOf(safety: TokenSafety): PairingCoinRead {
  const listed = quoteCoin(safety.mint);
  if (listed) return { ok: true, coin: listed };
  if (safety.kind === 'unread') return { ok: false, reason: `We could not read that coin just now (${safety.detail}). Try again in a moment.` };
  if (safety.kind === 'absent') return { ok: false, reason: 'There is no token at that address.' };
  if (safety.mint === TOKEN_2022_NATIVE_MINT) return { ok: false, reason: 'This is SOL under the newer token program. Pair with SOL itself.' };
  if (safety.verdict === 'blocked' || !safety.facts) return { ok: false, reason: safety.blocks[0]?.text ?? 'This address is not a token this site can use.' };
  const f = safety.facts;
  const symbol = claimedTicker(safety.mint, safety.symbol) ?? shortAddress(safety.mint);
  const odd = f.extensions.find((e) => !EXACT_EXTENSIONS.has(e));
  if (odd !== undefined) {
    return {
      ok: false,
      reason:
        odd === EXTENSION.TransferFeeConfig
          ? `${symbol} keeps back part of every transfer, so this site never prices a pool in it. It can still be the token of a pool: look it up and pair it with another coin.`
          : `${symbol} uses ${extensionPlain(odd)}, so this site never prices a pool in it.`,
    };
  }
  return {
    ok: true,
    coin: {
      mint: safety.mint,
      symbol,
      decimals: f.decimals,
      native: false,
      program: f.program === 'token-2022' ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM,
      risk: outsideRisk(symbol, f),
      outside: true,
    },
  };
}

/** The token program a read token is under (its mint's owner), for `canPair`; undefined when it was not read. */
export function tokenProgramOf(safety: TokenSafety | null | undefined): string | undefined {
  if (safety?.kind !== 'read' || !safety.facts) return undefined;
  return safety.facts.program === 'token-2022' ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM;
}

/**
 * Is `shown` the same pairing coin as `fresh` (both built from the chain, the second at
 * Review)? Everything a builder sizes or says with must match: mint, decimals, program,
 * the risk line the visitor read, and the name it was shown under.
 */
export function samePairingCoin(shown: QuoteCoin, fresh: QuoteCoin): boolean {
  return (
    shown.mint === fresh.mint &&
    shown.decimals === fresh.decimals &&
    shown.program === fresh.program &&
    shown.native === fresh.native &&
    shown.risk === fresh.risk &&
    shown.symbol === fresh.symbol &&
    shown.outside === fresh.outside
  );
}

/**
 * Where the Open a pool form opens a pool of this page's token and `other` (its "Another
 * coin"). A pool is read one way only (quotes.ts): one coin is what it is priced in, the other
 * its token, and the form is always on the TOKEN's page.
 *   - 'here': this page's token is the token, and `coin` the pairing coin, listed or not.
 *   - 'there': the other coin is the token, so the pool opens from its page, with this
 *     page's token as the coin it is paired with. `name` is what to call it.
 *   - 'no': never opened on this site, and why.
 */
export type PairChoice = { kind: 'here'; coin: QuoteCoin } | { kind: 'there'; mint: string; name: string } | { kind: 'no'; reason: string };

export function choosePair(token: TokenSafety, other: TokenSafety): PairChoice {
  const no = (reason: string): PairChoice => ({ kind: 'no', reason });
  if (other.mint === token.mint) return no('That is this token itself. Paste the other coin.');
  if (other.kind === 'unread') return no(`We could not read that coin just now (${other.detail}). Try again in a moment.`);
  if (other.kind === 'absent') return no('There is no token at that address.');
  if (other.mint === TOKEN_2022_NATIVE_MINT) return no('This is SOL under the newer token program. Pair with SOL itself.');
  if (other.verdict === 'blocked' || !other.facts) return no(other.blocks[0]?.text ?? 'This address is not a token this site can use.');
  const name = quoteCoin(other.mint)?.symbol ?? claimedTicker(other.mint, other.symbol) ?? shortAddress(other.mint);
  // A listed coin is the pairing coin of any pool it is in, the higher rank when both are.
  const listed = readPair(token.mint, other.mint);
  if (listed) {
    if (listed.tokenMint !== token.mint) return { kind: 'there', mint: other.mint, name };
    return isWithdrawOnly(listed.quote) ? no(withdrawOnlyWhy(listed.quote)) : { kind: 'here', coin: listed.quote };
  }
  // Two coins off the list: the side rule (quotes.ts `outsideSideOf`), by each mint's program.
  const tokenProgram = tokenProgramOf(token);
  const otherProgram = tokenProgramOf(other);
  if (!tokenProgram || !otherProgram) return no('We could not read which token program each coin is under. Try again in a moment.');
  const side = outsideSideOf({ mint: token.mint, program: tokenProgram }, { mint: other.mint, program: otherProgram });
  if (!side) return no('This site cannot read a pool of these two coins.');
  if (side.quoteMint === other.mint) {
    const coin = pairingCoinOf(other);
    return coin.ok ? { kind: 'here', coin: coin.coin } : no(coin.reason);
  }
  // This page's token would be the coin the pool is priced in: it must move exact amounts too.
  const mine = pairingCoinOf(token);
  if (!mine.ok) return no(`A pool of these two coins would be priced in this token. ${mine.reason}`);
  return { kind: 'there', mint: other.mint, name };
}
