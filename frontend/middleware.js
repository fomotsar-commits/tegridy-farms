/**
 * Edge middleware: dynamic OpenGraph cards for share links.
 *
 * The app is a SPA — every route serves the same index.html, so link-unfurl
 * crawlers (which don't run JS) see only the global site card. This
 * middleware intercepts KNOWN UNFURL BOTS and returns a tiny meta-only HTML
 * document:
 *   /nakamigos/*  collection cards with live floor price, and per-NFT cards
 *                 (name + image + floor) for ?token=<id> share links.
 *   /scan         token-scan share links (?token=<address>) — the scanner and
 *                 deployer graph both emit "Copy share link" URLs, so without
 *                 this every shared read unfurled as the generic site card.
 *   /deployer     deployer-report share links (?address=<address>).
 *   /read/<addr>  held-time share links — the card IS the holder's number, and
 *                 is the whole reason the share exists (wave seven, element M).
 *                 Its picture is the island's painted card for a wallet it reads.
 *   /lp/<room|mint>  the add's share link: a card for bots, the Add for people.
 *   /solana?out=<mint>  a trade's share link: the coin it buys, by its ticker
 *                 and its whole address (roadmap item 16).
 *
 * HONESTY RULE, one law for every card here: a card ASSERTS NOTHING OF THE
 * VENUE'S OWN. It states what the page measures, identifies the subject, and
 * repeats only figures somebody else published. It never carries a verdict,
 * score or band that this venue computed.
 *
 * That is why /scan and /deployer name their subject and stop: their read is
 * OURS, computed client-side from partly key-gated holder data, so a card
 * claiming "safe" or "concentrated" could contradict the page it links to.
 * Identity (name/symbol) is fetched from a keyless upstream and is factual; if
 * that lookup fails the card degrades to the address alone. Never invent either.
 *
 * And it is why /read MAY print a tier, without the rule bending. A heat
 * reading is not ours: Jungle Bay Island serves it whole, it is readable
 * server-side, and it is the same number the page itself will render. Printing
 * it is QUOTING the island verbatim, not asserting a band of our own — the
 * venue never computes, re-tiers or rounds it into a judgement. One law, and
 * both cards obey it. (Wording ruled by the island, wave seven answer two §1.6,
 * so the next reader finds one rule here rather than two.)
 *
 * The honesty that DOES bind here is the other one: a cold wallet and a failed
 * read both fall back to the generic card. A zero is never printed, because
 * "this wallet has no held time" and "we could not reach the island" are
 * different facts and neither of them is "0°".
 *
 * Humans and JS-rendering crawlers (Google/Bing) fall straight through to
 * the SPA — serving them the stub would hurt UX and SEO. Zero serverless
 * functions added: this runs at the edge.
 */

export const config = {
  matcher: ["/nakamigos/:path*", "/scan", "/deployer", "/read/:path*", "/lp/:path*", "/solana"],
};

/**
 * THE HOST THIS VENUE CLAIMS AS ITS OWN — never `new URL(req.url).origin`.
 *
 * KEEP IN SYNC with SITE_URL in src/lib/constants.ts. Inlined for the same reason
 * OG_COLLECTIONS below is: this middleware bundles standalone at the edge and cannot
 * reach into the app's TS sources. Drift is not left to memory — the two are
 * asserted equal by src/lib/__tests__/canonicalHost.test.ts.
 *
 * WHY IT MATTERS HERE MORE THAN ANYWHERE. Every card this file emits carries a
 * `rel=canonical` and an `og:url`, and it used to build both from the REQUEST
 * origin. The venue answers on more than one host, so the same share link
 * unfurled on `memetic.fun` and on `memetics.finance` produced two documents,
 * each swearing it was the canonical one — a crawler arriving on the alias was
 * told the alias was authoritative and could never converge. Fixing robots.txt
 * and sitemap.xml alone would have left this surface still doing it, and it is
 * the only surface a crawler reaches by following a share link.
 *
 * The request origin is still the right thing for the INTERNAL api/ fetches
 * below: those must hit THIS deployment (a preview build has to call its own
 * functions, not production's). Only the public-facing stamps move.
 */
const CANONICAL_ORIGIN = "https://memetics.finance";
// The venue's default card: Bayla at the door, the home page's first picture (index.html
// carries the same). A page with its own image (the island's painted card) keeps it.
const VENUE_CARD = `${CANONICAL_ORIGIN}/og.jpg`;

// Social unfurlers only — all fetch previews without executing JS.
const UNFURL_BOTS = /twitterbot|discordbot|telegrambot|facebookexternalhit|linkedinbot|slackbot|slack-imgproxy|slack-linkexpanding|whatsapp|embedly|pinterest(bot)?|redditbot|skypeuripreview|vkshare|tumblr/i;

// Inline copy of the marketplace collections: middleware bundles standalone.
// KEEP IN SYNC with src/nakamigos/constants.js COLLECTIONS (middleware.test.js
// pins keys and names). A venue collection's card names what the page offers;
// a view-only one says where it trades and fetches nothing (its reads live on
// Base, Solana or an ERC-1155 an Ethereum ERC-721 reader cannot answer).
const TRADING_FEATURES = "Live listings, rarity, P2P trades & wallet DMs";
export const OG_COLLECTIONS = {
  nakamigos: {
    name: "Nakamigos",
    contract: "0xd774557b647330C91Bf44cfEAB205095f7E6c367",
    supply: "20,000",
    image: "/splash/skeleton.jpg",
    features: TRADING_FEATURES,
  },
  gnssart: {
    name: "GNSS Art",
    contract: "0xa1De9f93C56C290C48849B1393b09EB616D55dbb",
    supply: "9,696",
    image: "/collections/gnssart.jpg",
    features: TRADING_FEATURES,
  },
  junglebay: {
    name: "Jungle Bay",
    contract: "0xd37264c71e9AF940E49795f0D3A8336aFAaFdda9",
    supply: "5,555",
    image: "https://nft-cdn.alchemy.com/eth-mainnet/5da8fc69b3357b9bfe42717280e7c102",
    features: TRADING_FEATURES,
  },
  junglebaygoldcards: {
    name: "Jungle Bay Gold Cards",
    contract: "0x6Aa03F42c5366E2664c887eb2e90844CA00B92F3",
    supply: "123",
    image: "https://i2c.seadn.io/ethereum/a83577bfb307408682cd44520d1c00d4/899e287b319c9faf45c57e2626c8a1/21899e287b319c9faf45c57e2626c8a1.png",
    // One shared image and no traits: there is no rarity to advertise.
    features: "Live listings, P2P trades & wallet DMs",
  },
  junglebaymemes: {
    name: "the memes by jungle bay x mfers artists",
    supply: null, // an ERC-1155: no single supply
    image: "https://i2c.seadn.io/ethereum/c2b8bd39b58546c7b9b4cd57ec000427/e70a60faad9893ac590a8a93ee9d20/1ae70a60faad9893ac590a8a93ee9d20.png",
    viewOnly: true,
    chain: "Ethereum",
    market: "OpenSea",
  },
  memeticseeds: {
    name: "Seeds from the Memetic Garden",
    supply: "369",
    image: "https://i2c.seadn.io/base/5e9fe098b5ce43d4bc0693febb0106f6/d270b900f8b40fc5bbc31834b38934/9dd270b900f8b40fc5bbc31834b38934.png",
    viewOnly: true,
    chain: "Base",
    market: "OpenSea",
  },
  junglets: {
    name: "Junglets",
    supply: "208",
    image: "https://wsrv.nl/?url=https%3A%2F%2Fna-assets.pinit.io%2F3zoVsecguqdcLcTBaSjNQyAyYLLLt1tn93agbKBJ9vSw%2Fb69c398c-8a8f-4b56-8f82-fdb0b1d3a16e%2F0&w=400&output=webp",
    viewOnly: true,
    chain: "Solana",
    market: null, // OpenSea has no Junglets page, and no other market is linked
  },
  bojungles: {
    name: "Bojungles",
    supply: "250",
    image: "https://i2c.seadn.io/collection/bojungless/image/8adbd4b81493e3f7de25ca395e66a1/b18adbd4b81493e3f7de25ca395e66a1.png",
    viewOnly: true,
    chain: "Base",
    market: "OpenSea",
  },
  raretowelie: {
    name: "RARE TOWELIE CARDS",
    supply: null, // an ERC-1155: no single supply
    image: "https://i2c.seadn.io/ethereum/0x2bcaad3cd618d0c0f87e153b3928e02bab757705/5580374b3cae2de37b5938be860eee5b.jpeg",
    viewOnly: true,
    chain: "Ethereum",
    market: "OpenSea",
  },
};

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

async function fetchJson(url, init, timeoutMs = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function ogHtml({ title, description, image, url, siteName = "Tradermigos", imageWidth, imageHeight, imageAlt }) {
  const t = esc(title);
  const d = esc(description);
  const i = esc(image);
  const u = esc(url);
  const s = esc(siteName);
  // The picture's size and words, printed only for a card that gives them: every other card's
  // HTML stays byte for byte what it was.
  const size = imageWidth && imageHeight
    ? `\n<meta property="og:image:width" content="${esc(imageWidth)}">\n<meta property="og:image:height" content="${esc(imageHeight)}">`
    : "";
  const ogAlt = imageAlt ? `\n<meta property="og:image:alt" content="${esc(imageAlt)}">` : "";
  const twAlt = imageAlt ? `\n<meta name="twitter:image:alt" content="${esc(imageAlt)}">` : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${t}</title>
<link rel="canonical" href="${u}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${s}">
<meta property="og:title" content="${t}">
<meta property="og:description" content="${d}">
<meta property="og:image" content="${i}">${size}${ogAlt}
<meta property="og:url" content="${u}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${t}">
<meta name="twitter:description" content="${d}">
<meta name="twitter:image" content="${i}">${twAlt}
</head>
<body><a href="${u}">${t}</a></body>
</html>`;
}

function respond(html) {
  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      // Unfurls tolerate staleness; keep bot traffic off the data APIs.
      "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
      "X-Robots-Tag": "noindex", // stub is for unfurlers, not search indexes
    },
  });
}

// ── Trust-tool cards (/scan, /deployer) ───────────────────────────────────
//
// These pages compute a DESCRIPTIVE MEASUREMENT client-side, partly from
// key-gated holder data. The card therefore identifies the subject and states
// what the page measures; it never asserts an outcome. See the file header.

const EVM_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;
// Solana mints are base58, 32-44 chars — the scanner accepts them too.
const SOLANA_MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const shortAddr = (a) => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

/**
 * Factual identity for a token address from GeckoTerminal (keyless, no secret at
 * the edge). Returns { name, symbol } or null. Purely descriptive — never a score.
 */
async function tokenIdentity(address) {
  const network = EVM_ADDRESS_RE.test(address) ? "eth" : "solana";
  const json = await fetchJson(
    `https://api.geckoterminal.com/api/v2/networks/${network}/tokens/${address}`,
    { headers: { Accept: "application/json" } },
  );
  const attrs = json?.data?.attributes;
  if (!attrs) return null;
  const name = typeof attrs.name === "string" ? attrs.name.slice(0, 64) : null;
  const symbol = typeof attrs.symbol === "string" ? attrs.symbol.slice(0, 16) : null;
  return name || symbol ? { name, symbol } : null;
}

async function trustCard(url) {
  // The PATH is the crawler's; the HOST is ours. See CANONICAL_ORIGIN.
  const pageUrl = CANONICAL_ORIGIN + url.pathname + url.search;
  const image = VENUE_CARD;
  const siteName = "memetics.finance";

  if (url.pathname === "/scan") {
    const token = (url.searchParams.get("token") || "").trim();
    const valid = EVM_ADDRESS_RE.test(token) || SOLANA_MINT_RE.test(token);
    if (!valid) {
      return respond(ogHtml({
        title: "Token Scanner | memetics.finance",
        description:
          "Paste any Ethereum or Solana token address for a holder-concentration and distribution read: effective holder count, top-holder shares, every exclusion listed, and a timestamp. A descriptive measurement, not a verdict.",
        image, url: `${CANONICAL_ORIGIN}/scan`, siteName,
      }));
    }
    const id = await tokenIdentity(token);
    const label = id ? `${id.name || id.symbol}${id.symbol && id.name ? ` (${id.symbol})` : ""}` : shortAddr(token);
    return respond(ogHtml({
      // NO verdict in the title — identity only. The read itself lives on the page.
      title: `${label}: token scan`,
      description:
        "Holder concentration and distribution, measured on-chain: effective holder count, top-holder shares, HHI and Nakamoto, with burns and contracts excluded and every exclusion listed. Open the scan for the full method and timestamp.",
      image, url: pageUrl, siteName,
    }));
  }

  // /deployer
  const address = (url.searchParams.get("address") || "").trim();
  if (!EVM_ADDRESS_RE.test(address)) {
    return respond(ogHtml({
      title: "Deployer Graph | memetics.finance",
      description:
        "Look up any wallet to see the tokens it deployed directly and where each one stands today. Gaps are stated plainly — factory-launched tokens and launch-time baselines are not covered.",
      image, url: `${CANONICAL_ORIGIN}/deployer`, siteName,
    }));
  }
  return respond(ogHtml({
    title: `Deployer report: ${shortAddr(address)}`,
    description:
      "The tokens this wallet deployed directly, and each one's current market state. A descriptive, method-disclosed read — not a fraud verdict — with its gaps stated plainly.",
    image, url: pageUrl, siteName,
  }));
}

// ── The held-time card (/read/<address>) ──────────────────────────────────
//
// Here the CARD IS THE PRODUCT. Everywhere else on this venue the unfurl is a
// courtesy for a link somebody sent; a held-time share exists only so the number
// travels, and a post whose card reads "memetics.finance" instead of "Elder ·
// 1,694 days held" has failed at the one job it had.
//
// Read direct from the island, not through our own ?resource=heat proxy: this
// runs server-side at the edge, so the upstream's CORS lock is irrelevant, and
// going through our own origin would trip the proxy's origin gate (a request
// from the edge carries no Origin header) for no gain.

const HEAT_BASE = "https://memetics.wtf/api/heat";
// The island paints a wallet's card itself. A link to a wallet it reads carries that
// picture; a cold or unread wallet keeps the venue's own, because the island's cold
// card prints "DAY 0" and the venue never posts a zero. The picture is the crawler's
// to fetch: this function only names it.
const CARD_BASE = "https://memetics.wtf/api/card";
const READ_DESCRIPTION = "Held time counts here. Read any wallet, no wallet needed.";
const READ_GENERIC_TITLE = "Read any wallet on Jungle Bay Island";

/**
 * A card-worthy reading, or null. Null covers three different facts on purpose —
 * unreachable, unreadable, and genuinely cold — because all three produce the
 * SAME card here, and none of them may produce a zero.
 */
async function heatReading(address) {
  const j = await fetchJson(`${HEAT_BASE}/${address}`, { headers: { Accept: "application/json" } });
  if (!j || typeof j !== "object") return null;
  if (typeof j.degrees !== "number" || !Number.isFinite(j.degrees)) return null;
  if (typeof j.tier !== "string" || !j.tier) return null;
  if (j.is_cold === true) return null; // a real answer, but not a number to boast
  const since = typeof j.held_since_unix === "number" ? j.held_since_unix : null;
  const asOf = typeof j.as_of_unix === "number" ? j.as_of_unix : null;
  // Days are the island's measured span, held_since to as_of — never to our clock.
  if (since === null || asOf === null) return null;
  return {
    tier: j.tier,
    degrees: j.degrees,
    days: Math.max(0, Math.floor((asOf - since) / 86400)),
  };
}

async function readCard(url) {
  const image = VENUE_CARD;
  const siteName = "memetics.finance";
  const address = (url.pathname.split("/")[2] || "").trim();

  const generic = () =>
    respond(ogHtml({
      title: READ_GENERIC_TITLE,
      description: READ_DESCRIPTION,
      image,
      url: `${CANONICAL_ORIGIN}/`,
      siteName,
    }));

  // An unparseable address is not an error worth a 400 here: a 400 shows the
  // reader NO card at all, where the generic one still says what the link is.
  // The human behind the same URL falls through to the SPA and meets the
  // instrument's own invalid-address state.
  if (!EVM_ADDRESS_RE.test(address) && !SOLANA_MINT_RE.test(address)) return generic();

  const r = await heatReading(address);
  if (!r) return generic();

  return respond(ogHtml({
    title: `${r.tier} · ${r.days.toLocaleString("en-US")} days held · ${r.degrees.toFixed(1)}° on Jungle Bay Island`,
    description: READ_DESCRIPTION,
    // The heat rides both addresses: X keeps a card per address, so a new number is a new card.
    image: `${CARD_BASE}?w=${address}&h=${r.degrees.toFixed(2)}`,
    url: `${CANONICAL_ORIGIN}/read/${address}?h=${r.degrees.toFixed(2)}`,
    siteName,
  }));
}

// ── The add's share link (/lp/<room>, /lp/<mint>), island answer thirty-one ──
//
// After an add, the receipt card's green button posts this link to X. Two readers reach it,
// so it answers before the bot gate: X's crawler (and the rest of UNFURL_BOTS) gets the
// island's card, the painting titled for the coin; a person is sent to the Add itself. The
// card states no figure of the venue's own. "Every trade pays you" is what an LP is: the
// pool's trade fee, less the venue's cut, goes to its LPs (src/lib/solana/receiptRead.ts).

// The sheet rooms by id, with the coin each one's card is titled for. KEEP IN SYNC with
// sheetRooms() in src/lib/sheet.ts (middleware.test.js pins ids and symbols).
export const LP_ROOMS = { bayla: "BAYLA", bobo: "BOBO", soy: "SOY", brainlet: "BRAINLET", rizz: "RIZZ" };
// The island's clean painting. A new file name, so X fetches it fresh: lp-card.jpg, cut from a mockup of
// X, carries X's own "From memetics.finance" label and is left in place for any card already drawn from it.
const LP_CARD = `${CANONICAL_ORIGIN}/share/lp-card-v2.jpg`;
const LP_CARD_ALT = "Bayla lays a glowing infinity brick on the island's plinth, under memetics.finance";
const LP_TITLE = (symbol) =>
  symbol ? `Hold $${symbol}'s floor. Every trade pays you.` : "Hold the floor. Every trade pays you.";
const LP_DESCRIPTION = (symbol) =>
  symbol
    ? `Add liquidity to $${symbol}'s pool on memetics.finance. Every trade in the pool pays you.`
    : "Add liquidity to any pool on memetics.finance. Every trade in the pool pays you.";
// A symbol read from outside reaches a card title only as a plain ticker: letters and digits, at most
// 12. One "$" of its own is dropped first (GeckoTerminal reads WIF as "$WIF"): the title prints its own.
const cardSymbol = (symbol) => {
  const s = typeof symbol === "string" ? symbol.replace(/^\$/, "") : "";
  return /^[A-Za-z0-9]{1,12}$/.test(s) ? s : null;
};

// The coins whose name belongs to ONE mint. The venue's screens show any other mint that takes one of
// these names as "fake BAYLA" (src/lib/solana/lp/identity.ts); its card names no coin. KEEP IN SYNC with
// WELL_KNOWN_NAMES in src/lib/solana/lp/tokenSafety.ts: middleware.test.js pins the list name for name,
// and `lpCopy` against that file's copiedWellKnownName ticker by ticker.
export const LP_KNOWN = [
  { label: "SOL", mint: "So11111111111111111111111111111111111111112", names: ["SOL", "WSOL", "Wrapped SOL", "Solana", "Wrapped Solana"] },
  { label: "USDC", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", names: ["USDC", "USD Coin", "USDCoin"] },
  { label: "USDT", mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", names: ["USDT", "Tether", "Tether USD", "USDTether"] },
  { label: "BAYLA", mint: "7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump", names: ["BAYLA"] },
  { label: "TOWELI", mint: null, names: ["TOWELI"] },
  { label: "BOBO", mint: "4nV5gNwwP68zUDat26ySChREqVaQaLudfJBkSgEzpump", names: ["BOBO"] },
  { label: "SOY", mint: "8zsZESzrGoYVi1dVH4QNWXJ2EfW4v287aEGNiDvQpump", names: ["SOY"] },
  { label: "BRAINLET", mint: "4XKGjKaKowFvL5sYwh2AKx72vj9iwC8MNvpL44E9pump", names: ["BRAINLET"] },
  { label: "RIZZ", mint: "5ad4puH6yDBoeCcrQfwV5s9bxvPnAeWDoYDj3uLyBS8k", names: ["RIZZ"] },
];
// The brand words of launchMetadata/validate.js that name a coin above: a copy anywhere in a ticker.
const LP_BRAND_WORDS = ["TOWELI", "BAYLA"];
const LP_LOOKALIKE = { 0: "O", 1: "I", 3: "E", 5: "S", 8: "B", L: "I" };
// A plain ticker's skeleton, as validate.js foldForCompare makes it: upper-cased, a digit read as the
// letter it stands in for, L as I, nothing but letters and digits kept.
const lpFold = (s) => [...s.toUpperCase()].map((c) => LP_LOOKALIKE[c] ?? c).filter((c) => /^[A-Z0-9]$/.test(c)).join("");

/** True when `ticker` (a plain one, as cardSymbol returns it) reads as a coin above and `mint` is not that coin. */
export function lpCopy(mint, ticker) {
  const whole = lpFold(ticker);
  if (!whole) return false;
  // A long brand word anywhere in the ticker, a short one at its start (validate.js containedBrands).
  const brands = LP_BRAND_WORDS.map(lpFold).filter((b) => (b.length >= 6 ? whole.includes(b) : whole.startsWith(b)));
  const said = [whole, ...brands];
  const known = LP_KNOWN.find((k) => k.names.some((n) => said.includes(lpFold(n))));
  return known ? known.mint !== mint : false;
}

async function lpLink(req) {
  const url = new URL(req.url);
  if (url.pathname !== "/lp" && !url.pathname.startsWith("/lp/")) return undefined;
  const seg = (url.pathname.split("/")[2] || "").trim();
  // A room is its id in any case (a link typed by hand). A mint is cased, and is read as written.
  const id = seg.toLowerCase();
  const room = Object.hasOwn(LP_ROOMS, id) ? id : null;
  const mint = !room && SOLANA_MINT_RE.test(seg) ? seg : null;

  // A person lands on the Add: the room's sheet, or the LP door on /pools. The redirect stays on
  // the deployment that served it, so a preview stays a preview.
  if (!UNFURL_BOTS.test(req.headers.get("user-agent") || "")) {
    const to = room ? `/${room}?sheet=add` : mint ? `/pools?mint=${mint}&task=add` : "/pools";
    return Response.redirect(new URL(to, url.origin).toString(), 307);
  }

  // A room's card is named from the room, with nothing read; any other token's from one identity read,
  // unless that ticker is a well-known coin's and this mint is not that coin: a copy's card names no coin.
  const read = mint ? cardSymbol((await tokenIdentity(mint))?.symbol) : null;
  const symbol = room ? LP_ROOMS[room] : read && !lpCopy(mint, read) ? read : null;
  return respond(ogHtml({
    title: LP_TITLE(symbol),
    description: LP_DESCRIPTION(symbol),
    image: LP_CARD,
    imageWidth: 2048,
    imageHeight: 1024,
    imageAlt: LP_CARD_ALT,
    url: room || mint ? `${CANONICAL_ORIGIN}/lp/${room ?? mint}` : `${CANONICAL_ORIGIN}/pools`,
    siteName: "memetics.finance",
  }));
}

// ── A trade's share link (/solana?out=<mint>), roadmap item 16 ──────────────
//
// The swap page's "Trade link copied" (SolanaSwapPage handleShare), a room's trade button
// (bungalowTradeRoute) and a buy's post for a coin with no room (arrival.ts BUY_LINK_ANY) all end
// in /solana?out=<mint>, and each one unfurled as the front page's card. This card names the coin
// the link buys, as the page opens on it (solanaOpeningPair.ts: a link's ?out= wins): its ticker
// and its whole address, and nothing else. No price, no route, no "beats Jupiter": those are the
// venue's own figures (the honesty rule above). A copy of a known coin reads "fake X", as the
// venue's screens print it (src/lib/solana/lp/identity.ts claimedTicker), and is not offered to buy.
// A person is not answered here: the swap page opens the trade (a room's coin, on its Buy sheet).

/** The coin a card names: a coin the venue names itself by its own label, with nothing read; any
 *  other by its one identity read. `copy`: that ticker reads as a known coin's and this mint is not
 *  that coin. Null when no plain ticker can be printed. */
async function coinTicker(mint) {
  const known = LP_KNOWN.find((k) => k.mint === mint);
  if (known) return { ticker: known.label, copy: false };
  const read = cardSymbol((await tokenIdentity(mint))?.symbol);
  return read ? { ticker: read, copy: lpCopy(mint, read) } : null;
}

async function swapCard(url) {
  const out = (url.searchParams.get("out") || "").trim();
  // No coin named: the page opens on its own default, so the site's own card stays.
  if (!SOLANA_MINT_RE.test(out)) return undefined;
  const coin = await coinTicker(out);
  const mint = `Mint: ${out}`;
  const words = !coin
    ? { title: "Buy this coin on memetics.finance", description: `On Solana. ${mint}` }
    : coin.copy
      ? { title: `fake ${coin.ticker} on memetics.finance`, description: `fake ${coin.ticker} on Solana. Its ticker copies another coin's. ${mint}` }
      : { title: `Buy $${coin.ticker} on memetics.finance`, description: `$${coin.ticker} on Solana. ${mint}` };
  return respond(ogHtml({
    ...words,
    image: VENUE_CARD,
    // The card is the coin's: what pays for it, and how much, are the sharer's and not the card's.
    url: `${CANONICAL_ORIGIN}/solana?out=${out}`,
    siteName: "memetics.finance",
  }));
}

export default async function middleware(req) {
  const lp = await lpLink(req); // before the bot gate: a person is answered here too
  if (lp) return lp;

  const ua = req.headers.get("user-agent") || "";
  if (!UNFURL_BOTS.test(ua)) return; // humans + JS crawlers → SPA

  const url = new URL(req.url);
  // THIS deployment's own origin — for calling our own api/ functions, and for
  // nothing a crawler ever reads. A preview build must hit its own functions, so
  // this one genuinely is the request's. Every public stamp uses CANONICAL_ORIGIN.
  const selfOrigin = url.origin;

  // A trade's share link. With no coin named it answers nothing, and the site's own card stays.
  if (url.pathname === "/solana") return swapCard(url);

  // Held-time share links (element M). Checked before the trust tools purely
  // because it is the most-shared surface of the wave.
  if (url.pathname === "/read" || url.pathname.startsWith("/read/")) {
    return readCard(url);
  }

  // Trust-tool share links (the scanner + deployer graph both emit them).
  if (url.pathname === "/scan" || url.pathname === "/deployer") {
    return trustCard(url);
  }

  const segments = url.pathname.split("/").filter(Boolean); // ["nakamigos", slug?, tab?]
  const slug = segments[1] || "";
  const collection = OG_COLLECTIONS[slug];
  const pageUrl = CANONICAL_ORIGIN + url.pathname + url.search;

  // /nakamigos landing (or unknown slug): site-level card
  if (!collection) {
    return respond(ogHtml({
      title: "Tradermigos — NFT trading floor",
      description: "Browse, trade, and analyze Nakamigos, GNSS Art & Jungle Bay. P2P swaps settled on Seaport, live floors, rarity, and a 1% flat fee that funds the treasury.",
      image: VENUE_CARD,
      url: `${CANONICAL_ORIGIN}/nakamigos`,
    }));
  }

  const absImage = (img) => (img.startsWith("http") ? img : CANONICAL_ORIGIN + img);

  // A view-only collection: where it trades, and no read (a ?token= link too).
  if (collection.viewOnly) {
    return respond(ogHtml({
      title: `${collection.name} | Tradermigos`,
      description: `${collection.supply ? `${collection.supply} items · ` : ""}On ${collection.chain}. ${collection.market ? `Browse it on Tradermigos; it trades on ${collection.market}.` : "See it on Tradermigos."}`,
      image: absImage(collection.image),
      url: pageUrl,
    }));
  }

  const floorData = await fetchJson(
    `${selfOrigin}/api/alchemy?endpoint=getFloorPrice&contractAddress=${collection.contract}`
  );
  const floor = floorData?.openSea?.floorPrice;
  const floorTxt = Number.isFinite(floor) ? `Floor ${floor.toFixed(4)} ETH · ` : "";

  // Per-NFT card for share links: /nakamigos/<slug>/<tab>?token=<id>
  const tokenId = url.searchParams.get("token");
  if (tokenId && /^\d{1,10}$/.test(tokenId)) {
    const meta = await fetchJson(
      `${selfOrigin}/api/alchemy?endpoint=getNFTMetadataBatch`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tokens: [{ contractAddress: collection.contract, tokenId }] }),
      }
    );
    const nft = meta?.nfts?.[0];
    const name = nft?.name || `${collection.name} #${tokenId}`;
    const img = nft?.image?.cachedUrl || nft?.image?.thumbnailUrl || nft?.image?.pngUrl || absImage(collection.image);
    return respond(ogHtml({
      title: `${name} | Tradermigos`,
      description: `${floorTxt}${collection.name} · Buy, bid, or send a P2P trade offer on Tradermigos.`,
      image: img,
      url: pageUrl,
    }));
  }

  // Collection card
  return respond(ogHtml({
    title: `${collection.name} | Tradermigos`,
    description: `${floorTxt}${collection.supply} items · ${collection.features} on Tradermigos.`,
    image: absImage(collection.image),
    url: pageUrl,
  }));
}
