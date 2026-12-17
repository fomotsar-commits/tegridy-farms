import type { SafetyReason } from './tokenSafety';
import type { PriceCheck, PriceReference } from './poolHealth';
import { LAUNCH_TIER_POOL } from './poolFinder';
import { WITHDRAW_ONLY_LINE } from './quotes';

// The few words a check's whole sentence folds under (owner, 2026-12-15: "text is absolutely
// minimized, or a drop down with minimized necessary info"). Each one is the FACT, never "Read
// this": a warning still warns with its drop-down closed. The whole sentence stays the
// drop-down's content (Tell / Notice short), so nothing is lost. Display only: nothing decides
// anything from these words.

/** Every token-safety code (tokenSafety.ts `SafetyReason`), as a Record so a new code must say. */
const TOKEN_SHORT: Readonly<Record<SafetyReason['code'], string>> = {
  'is-sol': 'This is wrapped SOL',
  'not-a-mint': 'Not a token this site can use',
  'not-initialized': 'Token was never set up',
  'freeze-authority': 'Creator can freeze it',
  'freeze-authority-accepted': 'Issuer can freeze it',
  'permanent-delegate-whitelist': 'Issuer can take it from any account',
  'transfer-fee': 'Keeps part of every transfer',
  'transfer-fee-mutable': 'Its transfer fee can be raised',
  extension: 'Pool program refuses its add-on',
  'interest-bearing': 'Wallet shows a growing amount',
  'scaled-amount': 'Wallet shows a scaled amount',
  'mint-authority': 'Creator can mint more',
  'metadata-mutable': 'Its name and picture can change',
  'no-metadata': 'No name on chain',
  'metadata-elsewhere': 'Its name is kept elsewhere',
  'metadata-unreadable': 'Its name record is unreadable',
  'copies-known-name': 'Copies a well-known name',
  'lookalike-letters': 'Name uses lookalike letters',
};

/** The short line for a token-safety code, or null for a code this file does not know. */
export function shortTokenWarning(code: string): string | null {
  return Object.prototype.hasOwnProperty.call(TOKEN_SHORT, code) ? TOKEN_SHORT[code as SafetyReason['code']] : null;
}

/** Every code `shortTokenWarning` knows: the test compares it with tokenSafety.ts. */
export const SHORT_TOKEN_CODES: readonly string[] = Object.keys(TOKEN_SHORT);

const AGAINST_SHORT: Readonly<Record<PriceReference, string>> = {
  outside: 'market',
  'own-average': 'its own average',
  'launch-pool': 'the launch pool',
};

/** "12.0% above market". */
function gapShort(diff: number, against: PriceReference): string {
  return `${(Math.abs(diff) * 100).toFixed(1)}% ${diff > 0 ? 'above' : 'below'} ${AGAINST_SHORT[against]}`;
}

/**
 * The short line for a price check (poolHealth.ts `PriceCheck`, opening.ts's `{ state: 'empty' }`),
 * or null when there is nothing to say (nothing typed yet). `coin` names the pairing coin when
 * Jupiter has no price for IT (`no-market` of `coin`): the token has one there.
 */
export function shortPriceState(price: PriceCheck | { state: 'empty' }, coin?: string): string | null {
  switch (price.state) {
    case 'empty':
      return null;
    case 'agrees':
      return `Price within 3% of ${AGAINST_SHORT[price.against]}`;
    case 'disagrees':
      return `Price ${gapShort(price.diff, price.against)}`;
    case 'no-trades-yet':
      return 'Launch price, no trades yet';
    case 'reserves-moved':
      return 'Untraded, yet holds extra';
    case 'too-quiet':
      return 'Too few trades to check price';
    case 'too-new':
      return 'Too new to check its price';
    case 'empty-pool':
      return 'One side is empty: no price';
    case 'no-market':
      return price.of === 'coin' ? `No ${coin ?? 'coin'} price to check against` : 'No market price to check against';
    case 'skipped':
      return 'Price not compared';
    case 'unread':
      return price.outside ? 'Outside price not read' : 'Price not checked';
  }
}

/**
 * A pool's, an opening's or a deposit's check line (poolHealth.ts `assessPool` and
 * `tokenReasons`, opening.ts `assessOpening`: their `reasons` and `warnings`), by its words.
 * Ordered: the first pattern that matches says it. Null for a line this file does not know,
 * so a caller shows the whole line in view rather than a wrong short one.
 */
const LINE_SHORT: ReadonlyArray<readonly [RegExp, string | ((m: RegExpMatchArray) => string)]> = [
  // assessPool: switches and status
  [/^Deposits are switched off/, 'Deposits switched off'],
  [/^Withdrawals are switched off/, 'Withdrawals switched off'],
  [/^The pool has a status setting this site does not know/, 'Unknown pool setting'],
  [/^This is SOL under the newer token program/, 'This is SOL (newer program)'],
  [/own account for one of its coins is frozen/, 'Pool account frozen'],
  [/^Swaps are blocked until (.+)\. Liquidity/, (m) => `Swaps blocked until ${m[1]}`],
  [/^Swaps open at (.+)\. Deposits/, (m) => `Opens ${m[1]}`],
  [/^Swaps are switched off/, 'Swaps switched off: earns nothing'],
  [/^We could not read the network clock/, 'Network clock not read'],
  [/^The pool is empty on one side/, 'One side is empty: no price'],
  [/^This pool is almost empty/, 'Almost empty: price easy to push'],
  [/^We could not check its price/, 'Price not checked'],
  [/^We could not read this pool.s fee settings/, 'Fee settings not read'],
  // tokenReasons
  [/^We could not read the token/, 'Token not read'],
  [/^The token does not exist/, 'Token does not exist'],
  [/^This site does not add to pools for this token/, 'Site does not add for this token'],
  [/^It calls itself by a well-known token/, 'Copies a well-known name'],
  [/^Its creator can freeze it inside/, 'Creator can freeze it in the pool'],
  [/^Its issuer can freeze it inside/, 'Issuer can freeze it in the pool'],
  [/^The amount a wallet displays for this token changes/, 'Wallet amount differs from raw'],
  [/^It keeps back part of every transfer/, 'Keeps part of every transfer'],
  [/^Whoever controls its transfer fee can raise it/, 'Its transfer fee can be raised'],
  // assessPool: price warnings
  [/^Its price is ([\d.]+% (?:above|below)) the outside price/, (m) => `Price ${m[1]} market`],
  [/^Its price is ([\d.]+% (?:above|below)) its own average/, (m) => `Price ${m[1]} its own average`],
  [/^Its price is ([\d.]+% (?:above|below)) the launch pool/, (m) => `Price ${m[1]} the launch pool`],
  [/^Jupiter has no price for (\S+) right now/, (m) => `No ${m[1]} price to check against`],
  [/^Jupiter has no market price for this token/, 'No market price to check against'],
  [/^This pool has traded for under/, 'Too new to check its price'],
  [/^Nobody has traded in this pool, yet it holds more/, 'Untraded, yet holds extra'],
  [/^This pool has had long gaps between trades/, 'Too few trades to check price'],
  // assessOpening
  [/^This site does not open a pool that prices this token in (\S+)\./, (m) => `No ${m[1]} pool for this token`],
  [/^We could not read the token.s decimals/, 'Token decimals not read'],
  [/^We could not work out the opening price/, 'Opening price not worked out'],
  [/^Your opening price is ([\d.]+% (?:above|below)) the market price/, (m) => `Opening ${m[1]} market`],
  [/^We could not get a market price from Jupiter/, 'Market price not read'],
  // the builder's own lines on a review (write/liquidity.ts `LP_COPY`): the cost keeps its number in view
  [/^At these amounts, a move back to .+? would take up to about (.+?) of what you put in/, (m) => `Could lose up to about ${m[1]}`],
  [/^What a move back to .+? would cost you at these amounts could not be worked out/, 'Cost of the price gap not worked out'],
  [/^An approved spender \(\S+\) can move up to .+? out of your (.+?) account/, (m) => `A spender can move your ${m[1]}`],
  // a pairing coin's own risk (quotes.ts `risk`, outsideCoin.ts `outsideRisk`)
  [/^USDC.s issuer \(Circle\) can freeze/, 'Circle can freeze a pool’s USDC'],
  [/^Whoever holds (.+?)’s freeze authority .*mint authority/s, (m) => `${m[1]} can be frozen in the pool, and more made`],
  [/^Whoever holds (.+?)’s freeze authority/, (m) => `${m[1]} can be frozen in the pool`],
  [/^Whoever holds (.+?)’s mint authority/, (m) => `More ${m[1]} can be made at any time`],
];

/**
 * The short line over panelKit's `cannotFundText`, from the same inputs and in its order:
 * what the wallet is short of first. Null exactly when that text is null.
 */
export function shortCannotFund(a: {
  quote: { native: boolean; symbol: string };
  lamports: bigint | null;
  setAside: bigint | null;
  availableQuote: bigint | null;
  availableToken: bigint | null;
}): string | null {
  const noToken = a.availableToken === 0n;
  if (a.quote.native) {
    if (a.availableQuote === 0n && a.setAside !== null && a.lamports !== null) return noToken ? 'Not enough SOL, and no token' : 'Not enough SOL for fees';
    return noToken ? 'Holds none of this token' : null;
  }
  const noCoin = a.availableQuote === 0n;
  if (a.setAside !== null && a.lamports !== null && a.lamports < a.setAside) return 'Not enough SOL for fees';
  if (noCoin) return noToken ? `Holds no ${a.quote.symbol} and no token` : `Holds no ${a.quote.symbol}`;
  return noToken ? 'Holds none of this token' : null;
}

/** A line held in another file, matched whole. */
const WHOLE_SHORT: ReadonlyMap<string, string> = new Map([[LAUNCH_TIER_POOL, 'Launch tier, without a launch']]);

/**
 * Lines that are already their own short line and stay whole in view: withdraw-only is one line
 * under Deposits by design, its why in the small print (PoolCard.withdrawOnly.test.tsx).
 */
export const STAYS_WHOLE: ReadonlySet<string> = new Set([WITHDRAW_ONLY_LINE]);

/**
 * The short line for one check's whole sentence, or null for a sentence this file does not know
 * and for one that stays whole (`STAYS_WHOLE`).
 */
export function shortCheckLine(text: string): string | null {
  if (STAYS_WHOLE.has(text)) return null;
  const whole = WHOLE_SHORT.get(text);
  if (whole) return whole;
  for (const [re, short] of LINE_SHORT) {
    const m = text.match(re);
    if (m) return typeof short === 'string' ? short : short(m);
  }
  return null;
}
