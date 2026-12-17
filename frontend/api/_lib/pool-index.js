// The pool index for our Solana pool program (cp-swap): `?resource=pools` on the
// aggregator catchall, reached through the vercel.json rewrite /api/pools (no function
// of its own; see api/SERVERLESS_BUDGET.md).
//
//   GET /api/pools?mint=<token mint>     → every pool holding this token, whatever it is
//                                           paired with: its pools with SOL first, then with
//                                           USDC, then with each island coin in rank, then
//                                           with any other token; deepest first in each
//   GET /api/pools?lpMint=<LP mint>      → the address of the pool whose share this is
//   GET /api/pools?all=1                 → every pool on the program, for the list shown
//                                           before a token is picked: the same order
//
// WHY A SERVER FUNCTION. The browser cannot list pools: `getProgramAccounts` stays OFF
// the /api/solrpc proxy (an open scan against a keyed RPC is the hole audit L-1 closed).
// But pools can sit at ANY address that signed their creation, so reading the "standard"
// address for a pair is not enough: a stranger can take that address first at a bad
// price or with an open time years away. This function does the scans that find them
// all, each filtered so the RPC only walks pool accounts holding the token, and caches
// the answer.
//
// ANY TWO TOKENS (owner, 2026-12-15: "i want to be able to pair any token with any token
// when opening a pool"). `?mint=X` asks the chain twice: every pool with X as its first
// token, and every pool with X as its second. A pool keeps its two tokens in one order
// (token0 < token1 by bytes, initialize.rs:54 and initialize_with_permission.rs:57), so X
// sits in exactly one slot, and the two scans are every pool holding X, whatever the other
// side is. Before any pair was allowed it was one scan per pairing coin, seven for an
// ordinary token. The answer keeps the pairing coins' order (`QUOTE_COINS` below: SOL, USDC
// and the island's five coins, owner rulings 2026-10-03 and 2026-11-07): X's pools with SOL,
// then with USDC, and so on, then X's pools with every other token, "the outside pairs".
//
// A PAIRING COIN AS THE TOKEN is searched as it always was: one scan for each coin that
// outranks it. A BAYLA/SOL pool is BAYLA's pool and never SOL's, so BAYLA is searched with
// SOL and USDC, BOBO with SOL, USDC and BAYLA, USDC with SOL, and SOL itself is a 400. The
// same rule as the browser's `quotesFor`. A pool of a pairing coin and any other token is
// the other token's pool (quotes.ts `readPair`), so it is found from that token's side.
// Scanning a coin's own mint in either slot would also walk every pool priced in it:
// thousands, one day, for SOL or USDC.
//
// WHAT IT RETURNS: ADDRESSES ONLY. The browser reads every address itself and checks it
// (owned by the program, decodes as a pool, holds the token). So this function is never
// trusted with a fact about a pool; at worst it can leave one out, which the page says.
// The answer does not say which coin an address is paired with: the browser reads that
// from the pool itself, and the shape is the one a browser on older code expects.
//
// FLOODING. Opening a pool costs little (rent only on fee tier 0), a pool can sit at any
// keypair, whose address an attacker can grind to sort first, and anyone can mint a new
// token for nothing. So the list is:
//   - in groups: one per pairing coin, then ONE for all the outside pairs. Never one per
//     other token: free tokens would split the list into nothing;
//   - ranked, within a group, by how much each pool holds, never by address: of THAT coin
//     in a coin's group, and of X itself among the outside pairs (the one token every pool
//     there holds, so the only amount they can be compared by). A vault counts only when
//     its coin's own token program owns it (X's is the one the mint check read). EVERY
//     pool a scan finds is ranked. Ranking only an address-ordered subset would let ground
//     addresses decide which pools are even weighed;
//   - never ranked across groups: 5 SOL and 5 USDC are not the same depth, and this
//     function reads no price. Each group's pools stay together, in order;
//   - shared by promise: with k groups, each is promised floor(MAX_POOLS / k) addresses,
//     and what a group does not use goes to the others, highest first. So junk pools in
//     one group can never push a real pool of ANOTHER group below that group's promise. To
//     push a real pool off the list an attacker must put more of the group's coin (of X,
//     among the outside pairs) than it holds into each of at least that many pools (12
//     with every group in play, all MAX_POOLS when the other groups are empty). The outside
//     pairs are a group only when X has one, so a token with none is answered exactly as
//     it was before any pair was allowed;
//   - more than MAX_SCANNED pools in any one group is a 502 ("could not read"), never a
//     cut list;
//   - `truncated` when any group had more pools than it was given; the page then never
//     says "no pools".
//
// `?all=1` is that list for every pool on the program: ONE scan, no token filter (fourteen
// before, each coin in either slot). A pool joins the group of the highest-ranked pairing
// coin it holds (a BAYLA/SOL pool is a SOL pool, the browser's `readPair` rule) and ranks
// by that coin. A pool holding no pairing coin joins the outside pairs, which share no
// token to rank by: they are listed by address, the one order that needs no price, their
// vaults are not read, and their promise bounds what a pile of them can take from the
// coins' groups.
//
// ALL OR NOTHING. If any scan or ranking fails, the whole answer is a 502 and nothing is
// cached. A list missing one group's pools would read as "this token has no pools with
// that coin", which nobody read.
//
// RATE LIMITS, on cache MISSES only (a cache hit costs the upstream nothing). Both count
// SCANS, the costly call: a `?mint=` miss is two scans for an ordinary token, and one for
// each coin that outranks a pairing coin (at most six); an `?lpMint=` miss one; an `?all=1`
// miss one.
//   - per IP: a fifth of the scan budget (120 a minute at the default), the whole request's
//     scans charged at once, before the mint check. Counted per request, as it once was, 30
//     a minute let one address send 210 scans (seven a token then), so two or three
//     addresses asking about random real tokens spent the whole budget and every other
//     visitor was turned away. A key that turns out not to be a mint is charged what it
//     would have cost: random keys spend an address's share as fast as real ones;
//   - the global scan budget (POOLS_GLOBAL_RPM), once per scan, all of it before the first
//     scan is sent. The budget exists to cap what the keyed RPC is asked for. 600 a minute
//     covers 300 ordinary-token misses. Raise the env if real traffic needs more; the
//     per-IP share follows it.
// The cache stays per instance. Vercel's edge already keeps each answer for every visitor
// (s-maxage below), and a flood of new mints misses any cache, shared or not.
//
// Hardening: GET only; the shared request-origin gate; the query must be exactly one
// base58 32-byte key (decoded, not pattern-matched); the key must be a token mint
// (one cheap account read, on its own global budget) before any scan is paid for, and a
// key that is not one is remembered for 10 minutes, so random keys cannot spend the scan
// budget; a response cap; the keyed RPC URL never leaves the server. Upstream failure
// is a 502, never an empty list: "no pools" is only ever said when every scan answered.
import { base58 } from "@scure/base";
import { checkRateLimit, checkGlobalLimit } from "./ratelimit.js";
import { readBoundedText, MAX_RESPONSE_BYTES } from "./bodycap.js";
import { logSafe } from "./logSafe.js";
import { isRequestOriginAllowed } from "./aggregator-proxy.js";
import { solanaRpcFetch } from "./solanaUpstreams.js";

/** The live cp-swap program (vault-owned), the same id on the local e2e validator. */
export const CP_SWAP_PROGRAM = "EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT";
export const WSOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const BAYLA_MINT = "7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump";
export const BOBO_MINT = "4nV5gNwwP68zUDat26ySChREqVaQaLudfJBkSgEzpump";
export const SOY_MINT = "8zsZESzrGoYVi1dVH4QNWXJ2EfW4v287aEGNiDvQpump";
export const BRAINLET_MINT = "4XKGjKaKowFvL5sYwh2AKx72vj9iwC8MNvpL44E9pump";
export const RIZZ_MINT = "5ad4puH6yDBoeCcrQfwV5s9bxvPnAeWDoYDj3uLyBS8k";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
/**
 * The coins a pool may pair a token with, in rank order. The server's own copy of
 * `QUOTE_COINS` in src/lib/solana/lp/quotes.ts (api/ is plain JS and does not import
 * it). A test pins the two together: same mints, same token programs, same order, and the
 * same `delisted: true` on a delisted coin's row (the TVL's $200 list reads it, venueTvl.js).
 * So a coin added or delisted in one place and not the other fails CI.
 * `program` is the token program the coin's mint is under, so the one a pool's vault
 * for that coin is under.
 */
export const QUOTE_COINS = Object.freeze([
  Object.freeze({ symbol: "SOL", mint: WSOL_MINT, program: TOKEN_PROGRAM }),
  Object.freeze({ symbol: "USDC", mint: USDC_MINT, program: TOKEN_PROGRAM }),
  Object.freeze({ symbol: "BAYLA", mint: BAYLA_MINT, program: TOKEN_2022_PROGRAM }),
  Object.freeze({ symbol: "BOBO", mint: BOBO_MINT, program: TOKEN_PROGRAM }),
  Object.freeze({ symbol: "SOY", mint: SOY_MINT, program: TOKEN_PROGRAM }),
  Object.freeze({ symbol: "BRAINLET", mint: BRAINLET_MINT, program: TOKEN_PROGRAM }),
  Object.freeze({ symbol: "RIZZ", mint: RIZZ_MINT, program: TOKEN_PROGRAM }),
]);
/** PoolState: `#[repr(C, packed)]`, 637 bytes with the discriminator (frontend program.ts). */
export const POOL_STATE_LEN = 637;
export const POOL_DISCRIMINATOR_B58 = base58.encode(Uint8Array.from([247, 237, 227, 245, 215, 195, 222, 70]));
export const OFFSETS = Object.freeze({ token0Vault: 72, lpMint: 136, token0Mint: 168, token1Mint: 200 });
/**
 * What a scan for one mint slot (`?mint=` of an ordinary token, and `?all=1`) reads of
 * each pool: its two vaults, its LP mint and its two mints, bytes 72 to 232. The mints say
 * which group a pool joins; the vaults rank it.
 */
export const WIDE_SLICE = Object.freeze({ offset: OFFSETS.token0Vault, length: OFFSETS.token1Mint + 32 - OFFSETS.token0Vault });
/**
 * Addresses returned per answer. The browser refuses a longer list (poolIndex.ts
 * `POOL_INDEX_MAX`, pinned to this by a test). It reads these plus the few it works out
 * itself: the launch pool, and the public tier's standard address for each coin.
 */
export const MAX_POOLS = 96;
/**
 * More pools than this in ONE group (one pairing coin's, or the outside pairs') is
 * answered as a 502, not ranked: about 300 SOL of never-refunded rent to reach, and 100
 * vault reads (8 at a time) to rank. A scan's answer is capped at MAX_RESPONSE_BYTES too
 * (5 MB, about 11,000 pools at WIDE_SLICE), and over it is a 502 as well.
 */
export const MAX_SCANNED = 10_000;
const RANK_CHUNK = 100;
const RANK_CONCURRENCY = 8;
/** Per chain call. The sibling handlers carry one too (heat.js, record-solana.js). */
const RPC_TIMEOUT_MS = 8000;

const CACHE_TTL_MS = 30_000;
const NOT_A_MINT_TTL_MS = 10 * 60_000;
const CACHE_MAX = 500;
/** The cheap "is this a token mint" read has its own budget, so random keys cannot spend the scan budget. */
const PRECHECK = { limit: Number(process.env.POOLS_PRECHECK_GLOBAL_RPM) || 3000, windowSec: 60, identifier: "pools-precheck" };
/** The scan budget: charged once per SCAN (RATE LIMITS above). */
const GLOBAL = { limit: Number(process.env.POOLS_GLOBAL_RPM) || 600, windowSec: 60, identifier: "pools" };
/** The scans of one `?mint=` miss for an ordinary token: its mint in either slot. */
export const TOKEN_SCANS = 2;
/** The scans of one `?all=1` miss: every pool, no token filter. */
export const ALL_SCANS = 1;
/** The most scans one request can cost: the last pairing coin, searched with every coin above it. */
const MOST_SCANS = Math.max(TOKEN_SCANS, ALL_SCANS, QUOTE_COINS.length - 1);
/** Per IP, in SCANS too: a fifth of the scan budget, and never less than the costliest request (RATE LIMITS above). */
const RATE = { limit: Math.max(MOST_SCANS, Math.floor(GLOBAL.limit / 5)), windowSec: 60, identifier: "pools" };

const cache = new Map();

/** Tests and the e2e harness only: forget every cached answer. */
export function __resetPoolIndexCache() {
  cache.clear();
}

/** A base58 string that decodes to exactly 32 bytes, re-encoded canonically; else null. */
export function parseKey(v) {
  if (typeof v !== "string" || v.length < 32 || v.length > 44) return null;
  try {
    const bytes = base58.decode(v);
    if (bytes.length !== 32) return null;
    const canonical = base58.encode(bytes);
    return canonical === v ? canonical : null;
  } catch {
    return null;
  }
}

/** One JSON-RPC call; returns `result`, throws on anything else (never "empty"). */
async function rpc(method, params, fetchImpl) {
  // The keyed upstream, then the spares when it cannot answer (solanaUpstreams.js).
  const res = await solanaRpcFetch(
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    },
    { fetchImpl, timeoutMs: RPC_TIMEOUT_MS },
  );
  if (!res.ok) throw new Error(`upstream HTTP ${res.status}`);
  const { text, truncated } = await readBoundedText(res, MAX_RESPONSE_BYTES);
  if (truncated) throw new Error("upstream response over cap");
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== "object") throw new Error("upstream answer is not an object");
  if (parsed.error) throw new Error(`upstream error ${String(parsed.error.code ?? "")}`);
  if (!("result" in parsed)) throw new Error("upstream answer carried no result");
  return parsed.result;
}

function base64Of(account) {
  const d = account && account.data;
  const b64 = Array.isArray(d) ? d[0] : null;
  if (typeof b64 !== "string") throw new Error("upstream account carried no base64 data");
  return Buffer.from(b64, "base64");
}

/**
 * The token program of `key` when it is an initialized token mint, else null. `lpMint`
 * must be a classic SPL mint (every pool's LP mint is); a `mint` may also be Token-2022.
 * The program is what a pool's vault for this token must be under to rank (FLOODING
 * above). Throws when the chain did not answer.
 */
async function tokenProgramOf(key, which, fetchImpl) {
  const result = await rpc("getAccountInfo", [key, { encoding: "base64", commitment: "confirmed" }], fetchImpl);
  if (!result || typeof result !== "object" || !("value" in result)) throw new Error("upstream answer carried no value");
  const v = result.value;
  if (v === null) return null;
  if (typeof v !== "object" || typeof v.owner !== "string") throw new Error("upstream account carried no owner");
  const data = base64Of(v);
  if (data.length < 82 || data[45] !== 1) return null;
  if (v.owner === TOKEN_PROGRAM) return data.length === 82 ? TOKEN_PROGRAM : null;
  if (v.owner === TOKEN_2022_PROGRAM && which === "mint") return data.length === 82 || (data.length > 165 && data[165] === 1) ? TOKEN_2022_PROGRAM : null;
  return null;
}

function compareBytes(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

const poolFilters = (extra) => [{ dataSize: POOL_STATE_LEN }, { memcmp: { offset: 0, bytes: POOL_DISCRIMINATOR_B58 } }, ...extra];

/** Every pool whose LP mint is `lpMint`: addresses only. */
async function scanLpMint(lpMint, fetchImpl) {
  const result = await rpc(
    "getProgramAccounts",
    [CP_SWAP_PROGRAM, { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: 0 }, filters: poolFilters([{ memcmp: { offset: OFFSETS.lpMint, bytes: lpMint } }]) }],
    fetchImpl,
  );
  if (!Array.isArray(result)) throw new Error("upstream answer carried no result list");
  return result.map((item) => {
    const k = parseKey(item && item.pubkey);
    if (!k) throw new Error("upstream answer carried an invalid address");
    return k;
  });
}

/**
 * The coins `mint` can be paired with, in rank order: every coin, or, when `mint` is
 * itself a coin, only the coins that outrank it. SOL has none. The same rule as
 * `quotesFor` in src/lib/solana/lp/quotes.ts, pinned to it by a test.
 */
export function quotesFor(mint) {
  const rank = QUOTE_COINS.findIndex((q) => q.mint === mint);
  return rank < 0 ? [...QUOTE_COINS] : QUOTE_COINS.slice(0, rank);
}

/**
 * How many addresses each group gets (each pairing coin's, in rank order, then the
 * outside pairs'), given how many pools each has (`totals`). Every group is promised
 * floor(max / k). Slots a group does not use go to the others, highest first. A group
 * never gets less than its promise because another group has many pools.
 */
export function shareSlots(totals, max = MAX_POOLS) {
  const promised = Math.floor(max / totals.length);
  const given = totals.map((n) => Math.min(n, promised));
  let spare = max - given.reduce((a, b) => a + b, 0);
  for (let i = 0; i < totals.length && spare > 0; i++) {
    const more = Math.min(spare, totals[i] - given[i]);
    given[i] += more;
    spare -= more;
  }
  return given;
}

/**
 * One coin's scan: every pool of exactly `mint` and `coin` (both mint slots matched),
 * each with the key of its vault for the coin. Not ranked yet.
 */
async function scanPair(mint, coin, fetchImpl) {
  const coinIs0 = compareBytes(base58.decode(coin.mint), base58.decode(mint)) < 0;
  const [token0, token1] = coinIs0 ? [coin.mint, mint] : [mint, coin.mint];
  const result = await rpc(
    "getProgramAccounts",
    [
      CP_SWAP_PROGRAM,
      {
        encoding: "base64",
        commitment: "confirmed",
        dataSlice: { offset: OFFSETS.token0Vault, length: 64 },
        filters: poolFilters([{ memcmp: { offset: OFFSETS.token0Mint, bytes: token0 } }, { memcmp: { offset: OFFSETS.token1Mint, bytes: token1 } }]),
      },
    ],
    fetchImpl,
  );
  if (!Array.isArray(result)) throw new Error("upstream answer carried no result list");
  const seen = new Set();
  const pools = [];
  for (const item of result) {
    const address = parseKey(item && item.pubkey);
    if (!address) throw new Error("upstream answer carried an invalid address");
    const slice = base64Of(item.account);
    if (slice.length !== 64) throw new Error("upstream answer carried a wrong-sized slice");
    if (seen.has(address)) continue;
    seen.add(address);
    // `depth` is how much of the coin the vault holds. -1 until read, and it stays -1 for
    // a vault that is missing or odd, which ranks last.
    pools.push({ address, vault: base58.encode(Uint8Array.from(slice.subarray(coinIs0 ? 0 : 32, coinIs0 ? 32 : 64))), program: coin.program, depth: -1n });
  }
  if (pools.length > MAX_SCANNED) throw new Error(`more than ${MAX_SCANNED} ${coin.symbol} pools for one token`);
  return pools;
}

/**
 * Every pool of `mint` with each of `coins`: one list of addresses per coin, in the
 * order given, deepest first. One scan per coin, then every pool's vault for its coin is
 * read to rank it. Throws when ANY scan or vault read failed, so one coin's failure
 * never leaves an answer that looks whole.
 */
async function scanPools(mint, coins, fetchImpl) {
  return rankDeepestFirst(await Promise.all(coins.map((coin) => scanPair(mint, coin, fetchImpl))), fetchImpl);
}

/**
 * One scan of every pool on the program with `extra` filters, each pool as its address,
 * its two vaults and its two mints (WIDE_SLICE), in token0/token1 order.
 */
async function scanWide(extra, fetchImpl) {
  const result = await rpc(
    "getProgramAccounts",
    [CP_SWAP_PROGRAM, { encoding: "base64", commitment: "confirmed", dataSlice: { ...WIDE_SLICE }, filters: poolFilters(extra) }],
    fetchImpl,
  );
  if (!Array.isArray(result)) throw new Error("upstream answer carried no result list");
  return result.map((item) => {
    const address = parseKey(item && item.pubkey);
    if (!address) throw new Error("upstream answer carried an invalid address");
    const slice = base64Of(item.account);
    if (slice.length !== WIDE_SLICE.length) throw new Error("upstream answer carried a wrong-sized slice");
    const key = (offset) => base58.encode(Uint8Array.from(slice.subarray(offset - WIDE_SLICE.offset, offset - WIDE_SLICE.offset + 32)));
    return { address, vaults: [key(OFFSETS.token0Vault), key(OFFSETS.token0Vault + 32)], mints: [key(OFFSETS.token0Mint), key(OFFSETS.token1Mint)] };
  });
}

const rankOf = (mint) => QUOTE_COINS.findIndex((q) => q.mint === mint);

/** No group may hold more than MAX_SCANNED pools (FLOODING above); `name` says which one did. */
function checkScanned(groups) {
  groups.forEach((pools, g) => {
    const name = g < QUOTE_COINS.length ? QUOTE_COINS[g].symbol : "outside-pair";
    if (pools.length > MAX_SCANNED) throw new Error(`more than ${MAX_SCANNED} ${name} pools in one answer`);
  });
}

/**
 * Every pool holding `mint`, an ordinary token (no pairing coin), whatever it is paired
 * with: two scans, the mint in the token0 slot, then in the token1 slot. One list per
 * pairing coin in `QUOTE_COINS` order, ranked by the coin's vault, then one list of the
 * outside pairs, ranked by the pool's vault of `mint` itself, which must be under
 * `mintProgram`, the token program its mint is under. Each deepest first. Throws when
 * either scan or any vault read failed.
 */
async function scanToken(mint, mintProgram, fetchImpl) {
  const slots = [OFFSETS.token0Mint, OFFSETS.token1Mint];
  const results = await Promise.all(slots.map((offset) => scanWide([{ memcmp: { offset, bytes: mint } }], fetchImpl)));
  const groups = [...QUOTE_COINS.map(() => []), []];
  const seen = new Set();
  results.forEach((pools, s) => {
    for (const p of pools) {
      // The filter asked for this mint in this slot: anything else is an answer to another question.
      if (p.mints[s] !== mint) throw new Error("upstream answer carried a pool that does not hold the token");
      if (seen.has(p.address)) continue;
      seen.add(p.address);
      const other = p.mints[1 - s];
      if (other === mint) continue; // never a pool: token0 < token1 (initialize.rs:54)
      const c = rankOf(other);
      // `depth` is how much the ranking vault holds: -1 until read, and it stays -1 for a
      // vault that is missing or odd, which ranks last.
      if (c >= 0) groups[c].push({ address: p.address, vault: p.vaults[1 - s], program: QUOTE_COINS[c].program, depth: -1n });
      else groups[QUOTE_COINS.length].push({ address: p.address, vault: p.vaults[s], program: mintProgram, depth: -1n });
    }
  });
  checkScanned(groups);
  return rankDeepestFirst(groups, fetchImpl);
}

/**
 * Every pool on the program, in one scan with no token filter: one list per pairing coin
 * in `QUOTE_COINS` order, then one of the outside pairs. A pool belongs to the
 * highest-ranked coin it holds, the browser's `readPair` rule (a BAYLA/SOL pool is a SOL
 * pool), and ranks by its vault of that coin, deepest first. A pool holding no coin is an
 * outside pair: no token is common to them all, so they are listed by address and their
 * vaults are not read.
 */
async function scanAllPools(fetchImpl) {
  const groups = [...QUOTE_COINS.map(() => []), []];
  const seen = new Set();
  for (const p of await scanWide([], fetchImpl)) {
    if (seen.has(p.address)) continue;
    seen.add(p.address);
    const ranks = p.mints.map(rankOf);
    const held = [0, 1].filter((s) => ranks[s] >= 0);
    if (held.length === 0) {
      groups[QUOTE_COINS.length].push({ address: p.address, vault: null, program: null, depth: -1n });
      continue;
    }
    const s = held.reduce((a, b) => (ranks[a] <= ranks[b] ? a : b));
    groups[ranks[s]].push({ address: p.address, vault: p.vaults[s], program: QUOTE_COINS[ranks[s]].program, depth: -1n });
  }
  checkScanned(groups);
  return rankDeepestFirst(groups, fetchImpl);
}

/**
 * The lists, ready to share: the outside pairs' list (always the last) joins only when it
 * holds a pool, so an answer with no outside pair is shared exactly as before any pair was
 * allowed (FLOODING above).
 */
function withOutside(lists) {
  return lists[lists.length - 1].length > 0 ? lists : lists.slice(0, -1);
}

/**
 * `scans` (one list of `{ address, vault, program, depth }` per group) as one list of
 * addresses per group, deepest first: every pool's ranking vault is read to rank it. A
 * pool with no vault to read (`?all=1`'s outside pairs) keeps depth -1, so its group is
 * in address order. Throws when any vault read failed.
 */
async function rankDeepestFirst(scans, fetchImpl) {
  // Vault reads for all the groups share the calls (100 keys each, 8 calls at a time): an
  // ordinary answer is ranked by ONE read, however many groups it has.
  const all = scans.flat().filter((p) => p.vault !== null);
  const chunks = [];
  for (let i = 0; i < all.length; i += RANK_CHUNK) chunks.push(all.slice(i, i + RANK_CHUNK));
  const readChunk = async (chunk) => {
    const r = await rpc(
      "getMultipleAccounts",
      [chunk.map((p) => p.vault), { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 64, length: 8 } }],
      fetchImpl,
    );
    if (!r || typeof r !== "object" || !Array.isArray(r.value) || r.value.length !== chunk.length) {
      throw new Error("upstream vault answer has the wrong shape");
    }
    r.value.forEach((acc, j) => {
      // A vault counts only under its coin's own token program (BAYLA's is Token-2022).
      // A missing or odd vault ranks last; the browser reads and judges it anyway.
      if (acc && acc.owner === chunk[j].program) {
        const b = base64Of(acc);
        if (b.length === 8) chunk[j].depth = b.readBigUInt64LE(0);
      }
    });
  };
  for (let i = 0; i < chunks.length; i += RANK_CONCURRENCY) {
    await Promise.all(chunks.slice(i, i + RANK_CONCURRENCY).map(readChunk));
  }
  // Each group is sorted on its own: amounts of different coins are never compared.
  const deepestFirst = (a, b) => {
    if (a.depth !== b.depth) return a.depth > b.depth ? -1 : 1;
    return a.address < b.address ? -1 : 1;
  };
  return scans.map((pools) => pools.sort(deepestFirst).map((p) => p.address));
}

function remember(cacheKey, entry) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(cacheKey, { at: Date.now(), ...entry });
}

export async function handlePoolIndex(req, res, fetchImpl = fetch) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!isRequestOriginAllowed(req)) return res.status(403).json({ error: "Origin not allowed" });

  // `resource` is the catchall's own routing key (the rewrite adds it); nothing else
  // may ride along.
  const q = { ...(req.query || {}) };
  delete q.resource;
  const keys = Object.keys(q);
  // `all=1`: every pool, for the list shown before a token is picked.
  if (keys.length === 1 && keys[0] === "all") {
    if (q.all !== "1") return res.status(400).json({ error: "all takes only 1" });
    return answerAll(req, res, fetchImpl);
  }
  const which = keys.length === 1 && (keys[0] === "mint" || keys[0] === "lpMint") ? keys[0] : null;
  const key = which ? parseKey(q[which]) : null;
  if (!which || !key) {
    return res.status(400).json({ error: "Give exactly one of mint or lpMint, as a Solana address" });
  }
  // SOL is the top coin: no coin outranks it, so it is never the token of a pool.
  // A pairing coin is searched with the coins above it; any other token in either slot.
  const isCoin = which === "mint" && rankOf(key) >= 0;
  const coins = isCoin ? quotesFor(key) : null;
  if (coins && coins.length === 0) {
    return res.status(400).json({ error: "Give the other token of the pair, not SOL itself" });
  }

  const cacheKey = `${which}:${key}`;
  const hit = cache.get(cacheKey);
  if (hit && hit.notAMint && Date.now() - hit.at < NOT_A_MINT_TTL_MS) {
    return res.status(404).json({ error: "That address is not a token mint" });
  }
  let payload;
  if (hit && hit.payload && Date.now() - hit.at < CACHE_TTL_MS) {
    payload = hit.payload;
  } else {
    // Two scans for an ordinary token, one per coin above a pairing coin, one for an LP
    // mint (RATE LIMITS above).
    const scans = which === "lpMint" ? 1 : coins ? coins.length : TOKEN_SCANS;
    if (!(await checkRateLimit(req, res, { ...RATE, cost: scans }))) return;
    if (!(await checkGlobalLimit(res, PRECHECK))) return;
    let found;
    let truncated;
    try {
      const program = await tokenProgramOf(key, which, fetchImpl);
      if (!program) {
        remember(cacheKey, { notAMint: true });
        return res.status(404).json({ error: "That address is not a token mint" });
      }
      // One charge per scan, all taken before the first scan is sent (RATE LIMITS above).
      for (let i = 0; i < scans; i++) {
        if (!(await checkGlobalLimit(res, GLOBAL))) return;
      }
      if (which === "mint") {
        const lists = coins ? await scanPools(key, coins, fetchImpl) : withOutside(await scanToken(key, program, fetchImpl));
        const given = shareSlots(lists.map((l) => l.length));
        found = lists.flatMap((l, i) => l.slice(0, given[i]));
        truncated = lists.some((l, i) => l.length > given[i]);
      } else {
        const all = [...new Set(await scanLpMint(key, fetchImpl))].sort();
        found = all.slice(0, MAX_POOLS);
        truncated = all.length > MAX_POOLS;
      }
    } catch (err) {
      console.error("[pools] scan failed:", logSafe(err));
      return res.status(502).json({ error: "The pool index could not read the chain" });
    }
    payload = {
      [which]: key,
      program: CP_SWAP_PROGRAM,
      pools: found,
      truncated,
      readAt: new Date().toISOString(),
    };
    remember(cacheKey, { payload });
  }

  return sendPayload(res, payload);
}

function sendPayload(res, payload) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=0, s-maxage=30, stale-while-revalidate=30");
  return res.status(200).json(payload);
}

/**
 * `?all=1`: every pool on the program, each pairing coin's deepest first, then the outside
 * pairs by address, the groups sharing MAX_POOLS by promise (`shareSlots`), exactly as a
 * `?mint=` answer is. One cache key for everyone, so the scan runs at most once per
 * CACHE_TTL_MS per instance. Charged to the scan budget once per scan, and to the visitor
 * all its scans at once. A failed scan or vault read is a 502, never a short list.
 */
async function answerAll(req, res, fetchImpl) {
  const hit = cache.get("all");
  if (hit && hit.payload && Date.now() - hit.at < CACHE_TTL_MS) return sendPayload(res, hit.payload);
  if (!(await checkRateLimit(req, res, { ...RATE, cost: ALL_SCANS }))) return;
  for (let i = 0; i < ALL_SCANS; i++) {
    if (!(await checkGlobalLimit(res, GLOBAL))) return;
  }
  let lists;
  try {
    lists = withOutside(await scanAllPools(fetchImpl));
  } catch (err) {
    console.error("[pools] scan of all pools failed:", logSafe(err));
    return res.status(502).json({ error: "The pool index could not read the chain" });
  }
  const given = shareSlots(lists.map((l) => l.length));
  const payload = {
    all: true,
    program: CP_SWAP_PROGRAM,
    pools: lists.flatMap((l, i) => l.slice(0, given[i])),
    truncated: lists.some((l, i) => l.length > given[i]),
    readAt: new Date().toISOString(),
  };
  remember("all", { payload });
  return sendPayload(res, payload);
}
