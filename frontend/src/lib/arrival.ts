import { getActiveBungalow, BAYLA_ART, BAYLA_BED_PIECE_IDS } from './bungalows';
import { SITE_URL } from './constants';
import { roomSpeaksOn } from './routeVoice';
// Type only, so this eagerly loaded module never pulls the heat oracle into the entry chunk.
import type { HeatTier } from './heat/heatOracle';

/** Who the venue speaks as here: 'venue', 'toweli' (the TOWELI bungalow, the classic
 *  Tegridy experience whole and untouched) or 'bungalow' (a room with its own identity).
 *  Synchronous and module-scope safe: pathname and localStorage only. The path is read
 *  first so /toweli speaks Tegridy on its very first visit. The room opened last speaks
 *  as the farm only on the farm's own pages (roomSpeaksOn): never on a venue route. */
export type ArrivalVoice = 'venue' | 'toweli' | 'bungalow';

/** Door paths that mean "the TOWELI bungalow", mirroring App.tsx's alias. */
const TOWELI_PATHS = new Set(['toweli', 'towelie']);

export function arrivalVoice(): ArrivalVoice {
  if (typeof window === 'undefined') return 'venue';
  return voiceAt(window.location.pathname, window.location.search);
}

/** arrivalVoice for a given path: what a component that already holds the router's
 *  location asks, so its answer never trails the address bar. */
export function voiceAt(pathname: string, search: string): ArrivalVoice {
  if (typeof window === 'undefined') return 'venue';
  try {
    const seg = pathname.split('/')[1]?.toLowerCase() ?? '';
    if (TOWELI_PATHS.has(seg)) return 'toweli';
    const q = new URLSearchParams(search).get('bungalow');
    if (q === 'toweli') return 'toweli';
  } catch { /* fall through to the stored choice */ }
  const active = getActiveBungalow();
  if (!active) return 'venue';
  if (active.id === 'toweli') return roomSpeaksOn(pathname, 'toweli') ? 'toweli' : 'venue';
  return active.identity ? 'bungalow' : 'venue';
}

/** Dispatched to invite the venue welcome (OnboardingModal listens); it never opens on its own. */
export const OPEN_VENUE_WELCOME_EVENT = 'open-venue-welcome';

/** True when the classic Tegridy voice should render (inside its bungalow). */
export function isToweliVoice(): boolean {
  return arrivalVoice() === 'toweli';
}

// The venue's own identity: copy pinned here so every surface quotes one source.

/** The launch-floor sentence. The caller passes heatLaunchFloor() and tierAtFloor(floor);
 *  between rungs no tier is named. Arguments, so this module stays free of the oracle. */
export function heatExampleLine(floor: number, tier: HeatTier | null): string {
  return tier
    ? `At ${floor} degrees you reach ${tier}, the tier that may plant a launch here.`
    : `The launch door opens at ${floor} degrees.`;
}

// The island paragraph's first two sentences: VENUE.heatPlain, and heatParagraph's opening.
const HEAT_OPENING =
  'Heat counts your warm days: every day you hold, weighted by size and by the coin. ' +
  'Your deepest room sets your heat; every other room adds a quarter of its own, ' +
  'so breadth amplifies depth and never replaces it.';

export const VENUE = {
  /** Brand wordmark halves (nav, footer, loader formation). */
  markMain: 'MEMETICS',
  markSub: '.FINANCE',
  name: 'MEMETICS.FINANCE',
  /** The island authors the standard; the venue is a place on its map, never run by it. */
  tagline: 'Memetic Finance on Jungle Bay Island',
  heroTitle: 'MEMETICS.FINANCE',
  heroLine: 'Held time counts here.',
  heroCopy:
    'The venue of Jungle Bay Island. Bungalows for meme communities, launches ' +
    'that open on Heat instead of hype, staking and swaps with every fee routed ' +
    'onchain where you can read it. Heat is held time, measured by the island’s ' +
    'instrument. It cannot be bought and it cannot be faked.',
  /** Plain language before the lore; every clause is live (the Farm, three chains, /scan). */
  heroPlain:
    'Stake meme tokens, swap on Ethereum, Base and Solana, and check any token before you buy.',
  /** Second person, present tense, the viewer's own stake. */
  heroHook: 'Your heat already exists. Your clock on a token starts at your first hold.',
  /** The island's sentence, verbatim: under the instrument, in the FAQ and in llms.txt. */
  heatOnePerson: 'One person, every wallet: linked wallets read as a single flame.',
  /** The island's sentences, verbatim: the hero and llms.txt carry the first two, the
   *  Maths fold the whole paragraph; islandClaims.test.ts pins them. Never a formula. */
  heatPlain: HEAT_OPENING,
  heatParagraph:
    `${HEAT_OPENING} Degrees are the temperature of that count: one real position held ` +
    'half a year reads 80°, Resident. Past Resident the number reads like fire: every ' +
    'degree costs a little more than the last, and the hottest flames stay in range. ' +
    'Size can raise what a day is worth, it cannot buy a day, and price never enters it. ' +
    'The rate is one curve for every wallet: nothing under 0.0001% of a supply, a full ' +
    'day at 0.01%, two at 1%, and never more. From a real position up, ten times the bag ' +
    'adds half a day. The tier words bind your island heat. Trading speed cannot move it.',
  heatDays: 'Your clock on a token starts at your first hold.',
  heatSize:
    'A real position earns a full day. The largest holders earn up to two. Dust earns ' +
    'nothing. An Ape counts by the piece: one is a full day, ten are two.',
  // Island answer twenty-four, §4: no rugs in any framing; the venue speaks in time.
  museLine: 'Nobody can buy last year.',
  museBy: 'Jungle Bay Island',
  /** Meta description, mirrored by index.html and usePageTitle. Names only what is live,
   *  and claims no certification: the venue is a candidate under the island's standard. */
  description:
    'memetics.finance is the venue of Jungle Bay Island. Bungalows for meme ' +
    'communities, Heat-gated launches, and verifiable staking and swaps on ' +
    'Ethereum, Base and Solana.',
  /** The public line agreed with Jungle Bay Island on 2026-10-18, verbatim, in plain ASCII:
   *  the footer on every page and llms.txt. Footer.eightLinks.test.tsx and llmsTxt.test.ts pin it. */
  venueLine:
    "memetics.finance is the island's venue: built and run by greencifer, its take shared " +
    "across the island after the venue's costs, every month, read on chain.",
} as const;

/**
 * Bayla's line at the door (island answer twenty-four, build 4): the island's words, one
 * sentence per state, not reworded. lib/baylaLine.ts picks the line; every surface quotes
 * this one source.
 */
/** A wallet's degrees and the tier word the venue prints for it, when it prints one (heatOracle.ts printedTier). */
const degreesAndTier = (degrees: string, tier: string | null) => (tier ? `${degrees}° ${tier}` : `${degrees}°`);

/** The unit beside a count, in plain English: the singular at one, the plural otherwise ("1 day",
 *  "2 days", "0 days") (island answer twenty-eight, §2.1). */
export const dayWord = (n: number) => (n === 1 ? 'day' : 'days');

export const BAYLA_LINES = {
  noWallet: 'Your held time already has a number. Paste any wallet.',
  cold: '0\u00b0 today. Hold any island coin and your clock starts tonight.',
  warmInRoom: (degrees: string, tier: string | null) => `${degreesAndTier(degrees, tier)}. Every day in this pool counts double.`,
  warmDays: (degrees: string, tier: string | null, days: number) => `${degreesAndTier(degrees, tier)}. Resident in ${days} ${dayWord(days)}.`,
  warmPick: (degrees: string, tier: string | null) => `${degreesAndTier(degrees, tier)}. Pick a bungalow and add to its pool.`,
  // The door is not open yet, on any screen (answer twenty-six, §2.7).
  open: (degrees: string, tier: string | null) => `${degreesAndTier(degrees, tier)}. Warm enough. The door opens on the island's word.`,
  // On the launch door's own screen, under the floor: the degrees alone (answer twenty-six, §2.7).
  doorDays: (degrees: string, days: number) => `${degrees}°. Resident in ${days} ${dayWord(days)}.`,
  doorWarming: (degrees: string) => `${degrees}°. Every held day counts toward the door.`,
  slow: (price: string, age: string) => `Jupiter is slow. The pool's own price is ${price}, read ${age} ago. Adding stays open.`,
  /** In a room, for a wallet read to hold no share in its pool (island answer forty, §3 piece 2). One "$" of the coin's own is dropped. */
  darkBrick: (coin: string) => `Your brick in $${coin.replace(/^\$/, '')}'s floor is dark.`,
  done: 'Done. Your fee went to the island. Read it.',
  intelFire: (bayla: string) => `The fire took ${bayla} $BAYLA this week.`,
  buttons: {
    read: 'Read heat',
    start: 'Start the clock',
    add: (coin: string) => `Add ${coin}`,
    pick: 'Pick',
    launch: 'Launch',
    receipt: 'Receipt',
  },
} as const;

/**
 * The three drawn screens of session B (island answer twenty-five), their words exactly as
 * drawn, and the trencher layer's (answer twenty-four, build 7). Not reworded; every surface
 * quotes this one source. No minimum is printed under an amount (answer twenty-five, §2).
 */
export const SHEET_WORDS = {
  back: 'Back to the room',
  /** Over a page that is not a room (/pools, the home): answer twenty-seven raised the sheet there. */
  backOff: 'Back',
  poolLine: (coin: string) => `SOL + ${coin} pool · Solana`,
  unit: 'SOL',
  chips: ['0.05 SOL', '0.5 SOL', 'Max SOL'] as const,
  /** Its value is the venue's own price text ("1 BAYLA = 0.000007394 SOL", lib/solana/lp/format.ts priceText). */
  poolPrice: 'Pool price',
  /** Its value is the shared list's price with its age ("0.000007465 SOL · read 37 s ago", sharedPrices.ts readAgo). */
  outsidePrice: 'Outside price',
  youGet: 'You get',
  add: (coin: string) => `Add SOL + ${coin}`,
  buy: (coin: string) => `Buy ${coin}`,
} as const;

export const COUNTDOWN_WORDS = {
  // The door is not open yet, and the eyebrow says so (answer twenty-six, §2.4).
  eyebrow: 'THE LAUNCH DOOR · NOT OPEN YET',
  /** The wallet's degrees alone, never a tier word (answer twenty-six, §2.4). */
  standing: (degrees: string) => `${degrees}°`,
  days: dayWord,
  unserved: 'about half a year',
  under: 'to the door, if you hold from today.',
  /** Under `unserved` (island answer thirty-four): half a year counts from a real position, and a
   *  stranger, a cold wallet and a dust bag at 0° hold none today. */
  underUnserved: 'to the door, from your first real buy.',
  today: '0° today',
  door: (floor: number) => `${floor}° · the door`,
  line: 'Residents launch here. Nobody can buy last year.',
  button: 'Start the clock',
  roster: (n: number) =>
    n === 1 ? '1 flame is warming toward the door right now.' : `${n} flames are warming toward the door right now.`,
  /** At the floor and up, the door closed (answer twenty-six, §2.6): the number is the wallet's degrees. */
  warmUnder: "warm enough. The door opens on the island's word.",
  warmLine: 'You are on the list the day it opens.',
  add: (coin: string) => `Add ${coin}`,
  pick: 'Pick a bungalow',
} as const;

/** A reading under Observer (answer twenty-six, §2.8): its degrees and no tier word, and this where
 *  the word stood; and the ladder's bottom rung, as the island's own ladder names it ("COLD below"). */
export const HEAT_WORDS = {
  noTier: 'Your clock starts at your first hold.',
  ladderCold: 'Cold',
} as const;

/** A ticker as the card's words print it after their own "$": one "$" of the coin's own is dropped
 *  (GeckoTerminal reads WIF as "$WIF"). */
const bare = (coin: string) => coin.replace(/^\$/, '');
/** The add's post (island answer thirty-one): what they did, what they are now, what it pays. `null`: the
 *  venue read no ticker of the coin's own (none at all, or a copy's), and the post names no coin (answer thirty-four).
 *  ONE LINK A POST (island answer thirty-five): the sentence names no site. X draws one card a post, the
 *  FIRST link's, and links a bare "memetics.finance" by itself: with the site named here, every posted add
 *  drew the front page's card and never the add's own. The link below and its card name the site. */
const LP_POST = (coin: string | null) =>
  coin === null
    ? "Just added liquidity. I'm part of the floor now. Every trade in the pool pays me."
    : `Just added liquidity to $${bare(coin)}. I'm part of the floor now. Every trade in the pool pays me.`;
/** The link it ends with: the coin's room, or its mint (middleware.js unfurls it, and sends a person to the Add). */
const LP_LINK = (roomIdOrMint: string) => `${SITE_URL}/lp/${roomIdOrMint}`;
/** A buy's post in a room, beside its GIF (island answer thirty-six): the shore's own line, said by the buyer. */
const BUY_POST = (coin: string) => `Just bought $${bare(coin)}. I'm on the shore now. Every light here holds it.`;
/** The link it ends with: the room with its Buy open. */
const BUY_LINK = (roomId: string) => `${SITE_URL}/${roomId}?sheet=buy`;
/** A buy's post for a coin with no shore on the island (the moment for every coin, 11-19): what they did, nothing it is not. */
const BUY_POST_ANY = (coin: string) => `Just bought $${bare(coin)}.`;
/** The link it ends with: the venue's swap, buying that coin (solanaOpeningPair.ts, `?out=`). */
const BUY_LINK_ANY = (mint: string) => `${SITE_URL}/solana?out=${mint}`;

export const RECEIPT_WORDS = {
  bought: (amount: string, coin: string) => `Bought ${amount} ${coin}`,
  boughtFor: (amount: string, paid: string) => `for ${amount} ${paid}, on the venue`,
  /** The venue's own word for a sale (the swap page's "Sold"); the island drew the buy and the add. */
  sold: (amount: string, coin: string) => `Sold ${amount} ${coin}`,
  /** `quote` is the pool's pairing coin (any of `QUOTE_COINS`: SOL, USDC or an island coin), `pair` what went in of it. */
  added: (pair: string, quote: string, amount: string, coin: string) => `Added ${pair} ${quote} + ${amount} ${coin}`,
  addedTo: (quote: string, coin: string) => `to the ${quote} + ${coin} pool`,
  fee: 'Fee',
  toLps: "To this pool's LPs",
  toVenue: 'To the venue and the island',
  /** A split's rows: the pool's fee is on our part of the order only, and Jupiter's part pays the site fee. */
  splitPoolFee: "Fee on our pool's part",
  splitSiteFee: "Site fee on Jupiter's part",
  signature: 'Signature',
  noFee: 'No venue fee on an add',
  dayOne: (coin: string) => `Day 1 of your clock on ${coin} starts tonight.`,
  double: 'Every day in this pool counts double from tomorrow.',
  kept: (coin: string) => `Your clock on ${coin} kept counting.`,
  /** Under the title once the buyer's light lands on the shore (island answer thirty, §2). */
  shore: (coin: string) => `You're on $${bare(coin)}'s shore. Every light here holds it.`,
  /** The words of `shore` the island's drawing marks, bold in the shore's green. */
  shoreMark: (coin: string) => `$${bare(coin)}'s shore.`,
  /** A sale: the light stays on the shore, cooling (island answer thirty, §1). */
  shoreCooling: 'Your light stays on the shore, cooling. The island remembers every day you held.',
  /** The line under an add's title from the landing on (island answer thirty-two). `null`: no ticker of
   *  the coin's own was read, and the line names no coin (answer thirty-four). */
  floor: (coin: string | null) =>
    coin === null ? "You're part of the floor now. Every trade in the pool pays you." : `You're part of $${bare(coin)}'s floor now. Every trade in the pool pays you.`,
  /** The words of `floor` the island's drawing marks, bold in the token's hue. */
  floorMark: (coin: string) => `$${bare(coin)}'s floor`,
  share: 'Share your card',
  back: 'Back to the room',
  cardUrl: (wallet: string) => `https://memetics.wtf/card/${wallet}`,
  shareX: 'Share on X',
  lpPost: LP_POST,
  lpLink: LP_LINK,
  /** X's composer with the post written: nothing is published until the person posts it. */
  lpIntent: (coin: string | null, roomIdOrMint: string) => `https://x.com/intent/post?text=${encodeURIComponent(`${LP_POST(coin)} ${LP_LINK(roomIdOrMint)}`)}`,
  buyPost: BUY_POST,
  buyLink: BUY_LINK,
  buyPostAny: BUY_POST_ANY,
  buyLinkAny: BUY_LINK_ANY,
  /** Under Share on X while the GIF is fetched (a phone tapped before it was in hand), then when it is. */
  momentGetting: 'Getting your GIF…',
  momentReady: 'Your GIF is ready. Tap Share on X.',
  /** On a computer: X's composer opens with the words, and the GIF is saved to drop in. */
  momentSaved: 'Your GIF is saved. Add it to the post.',
} as const;

export const TRENCHER_WORDS = {
  since: (coin: string, monthYear: string) => `In ${coin} since ${monthYear}.`,
  sinceEarlier: (coin: string, monthYear: string, pct: number) => `In ${coin} since ${monthYear}, earlier than ${pct}% of today's holders.`,
  harbor: (signed: number, day: number) => `${signed} of 3 Residents have signed it in · day ${day} of 90`,
  the369: 'up 369% a year after it moves in: 369,000 $BAYLA to each signer who held',
  bringHome: 'Bring it home: three Residents sign it in.',
  doubleDays: (day: number) => `Day ${day} in the pool = ${2 * day} warm days.`,
  poolPays: (pct: string) => `Our pool pays ${pct}% more than Jupiter right now.`,
  timeline: 'Art on this timeline since 2021, every day.',
} as const;

/** The share of the venue's fee a call's rate is, as the island's page says it ("A fifth of it is theirs"). */
const CUT_SHARE: Readonly<Record<number, string>> = { 5: 'A tenth', 8: '16%', 10: 'A fifth', 15: 'Three tenths', 20: 'Two fifths' };
/** A call's rate as a whole percent of the venue's 50 points (16% is 8). */
const cutPct = (bps: number) => `${Math.round(bps * 2)}%`;
/** "41 days ago", "today". */
const ago = (days: number) => (days < 1 ? 'today' : `${days} ${dayWord(days)} ago`);
/** "sold 3 days later", "sold the same day", "sold" when the day was not read. */
const soldLater = (days: number | null) => (days === null ? 'sold' : days < 1 ? 'sold the same day' : `sold ${days} ${dayWord(days)} later`);
/** A call's link: the buy's own signature (lib/call/callKey.ts callPath). */
const CALL_LINK = (signature: string) => `${SITE_URL}/call/${signature}`;
/** A buy's post (the island's page, the owner's yes 11-28): it promises what the call proves. */
const CALL_POST = (coin: string) => `Calling $${bare(coin)}. If I sell, you’ll see it.`;
const AGAIN_POST = (coin: string, days: number) => `Called $${bare(coin)} ${ago(days)}. Still holding. If I sell, you’ll see it.`;
const intentOf = (text: string) => `https://x.com/intent/post?text=${encodeURIComponent(text)}`;

/**
 * THE CALL (the island's answer forty §2, its page as answer forty-one redrew it in SOL; the owner's yes
 * 11-28): a buy shared from the venue is a call. The words are the page's; the few it never met (a cut
 * left out for a reason other than a sale, the page's own states) are marked where they stand.
 */
export const CALL_WORDS = {
  title: (who: string, coin: string) => `${who} called ${coin}`,
  titleOwn: (coin: string) => `Your call on ${coin}`,
  ago,
  holding: 'still holding',
  sold: soldLater,
  youSold: (days: number | null) => `you ${soldLater(days)}`,
  heat: 'Their heat',
  /** "Resident · 173 days held". A reading under Observer prints its degrees (heatOracle.ts printedTier). */
  heatLine: (word: string, days: number) => `${word} · ${days} ${dayWord(days)} held`,
  since: 'Since the call',
  answered: 'Answered',
  answeredLine: (bought: number, more: boolean, holding: number | null) =>
    holding === null ? `${bought}${more ? '+' : ''} bought` : `${bought}${more ? '+' : ''} bought · ${holding} still hold`,
  youPay: 'You pay',
  youPayCut: (bps: number) => `0.5% fee. ${CUT_SHARE[bps] ?? cutPct(bps)} of it is theirs, only while they hold.`,
  youPaySold: '0.5% fee. None of it goes to them: they sold.',
  /** Until the caller's heat is read: no share is said that could change under the reader's eyes. */
  youPayWaiting: '0.5% fee.',
  /** Jupiter's own program refused the venue's fee on this route (6014): the buy goes with none, so no cut. */
  youPayNoFee: 'No fee on this route, so nobody is paid.',
  readingPrice: 'Reading the price…',
  noPrice: 'No price just now',
  hold: 'Hold to buy with them',
  holdSold: 'Hold to buy',
  /** After "A tap does nothing. Hold for one second." (lib/hold.ts HOLD_WORDS.hint). */
  hintTail: ' Your buy becomes your own call.',
  // The caller's own phone.
  paidToYou: 'Paid to you',
  paidFrom: 'from the buyers’ own fees',
  paidStopped: 'stopped when you sold',
  yourCut: 'Your cut',
  cutAs: (bps: number, tier: string | null) => (tier ? `${cutPct(bps)} as a ${tier}` : `${cutPct(bps)} from a first call`),
  cutNone: 'Nothing since you sold',
  next: 'Next',
  nextIn: (days: number) => `in ${days} more ${dayWord(days)} of holding`,
  onRecord: 'On your record',
  forGood: 'For good',
  ownHint: { lead: 'Every buy through your call pays you, ', strong: 'only while you hold.', tail: '' },
  ownHintSold: { lead: '', strong: 'You sold.', tail: ' This call pays nobody now, and it stays on your record.' },
  again: 'Share it again',
  againPost: AGAIN_POST,
  againIntent: (coin: string, days: number, signature: string) => intentOf(`${AGAIN_POST(coin, days)} ${CALL_LINK(signature)}`),
  // The receipt after a buy through a call.
  through: (paid: string, who: string) => `${paid} SOL, through ${who}’s call`,
  onVenue: (paid: string) => `${paid} SOL, on the venue`,
  shoreLead: 'Your light is on ',
  shoreMark: 'this call’s shore.',
  wasPaid: (who: string) => ` ${who} was just paid.`,
  /** Why nobody was paid: the page's sale, and (not on the page) every other reason a cut is left out. */
  nobodyPaid: {
    sold: ' The caller sold, so nobody was paid.',
    'balance-unread': ' The caller’s balance could not be read, so nobody was paid.',
    'too-long': ' This route had no room for the caller’s cut, so nobody was paid.',
    'not-added': ' The caller’s cut could not be added to this route, so nobody was paid.',
    'no-fee': ' This buy carried no venue fee, so nobody was paid.',
    'own-call': ' It was your own call, so nobody was paid.',
  },
  fee: 'Fee',
  toCaller: (who: string) => `To ${who}`,
  cutOfIt: (sol: string) => `${sol} SOL of it`,
  whileTheyHold: 'only while they hold',
  yourCall: 'This buy is your call now. It pays you while you hold.',
  back: 'Back to the call',
  post: CALL_POST,
  link: CALL_LINK,
  intent: (coin: string, signature: string) => intentOf(`${CALL_POST(coin)} ${CALL_LINK(signature)}`),
  // The page's own states (not on the island's page).
  reading: 'Reading the call from the chain…',
  notFound: 'No buy with this signature was found on Solana.',
  notABuy: 'This signature is not a buy, so it is not a call.',
  notACall: 'This coin is bought at the venue’s smaller fee, with no cut to share, so a buy of it is not a call.',
  connectBuy: 'Buy with them',
  /** The caller sold: the press says buy, as the hold does ("Hold to buy"), never "with them". */
  connectBuySold: 'Buy',
  unread: 'The call could not be read just now.',
  readAgain: 'Read it again',
  unreadRow: 'could not be read',
} as const;

// Loader identity: which words the particles form, which the glitch flashes, which art shows.

export interface LoaderIdentity {
  main: string;
  sub: string;
  subliminal: string[];
  /** Gallery override: null keeps the classic collection. */
  gallery: Array<{ src: string; title: string }> | null;
}

const VENUE_LOADER: LoaderIdentity = {
  main: VENUE.markMain,
  sub: VENUE.markSub,
  subliminal: ['MEMETICS', 'HEAT', 'HELD TIME', 'JUNGLE BAY'],
  // Bayla canon pieces lead; the last shatters into the vortex that forms the venue's name.
  // The ape-in-bed piece is left out (owner, 2026-11-28): see BAYLA_BED_PIECE_IDS.
  gallery: BAYLA_ART.filter((a) => !BAYLA_BED_PIECE_IDS.has(a.id)).map((a) => ({ src: a.src, title: a.title })),
};

const TOWELI_LOADER: LoaderIdentity = {
  main: 'TOWELI',
  sub: 'FARM',
  subliminal: ['TOWELI', 'FAFO', 'DM+T', 'WAGMI'],
  gallery: null,
};

export function loaderIdentity(): LoaderIdentity {
  return arrivalVoice() === 'toweli' ? TOWELI_LOADER : VENUE_LOADER;
}
