// The venue's total value locked, `?resource=venue-tvl` on the catchall, for the home page.
// Read from the chains when asked, at most once a minute per instance (the edge keeps the
// answer for a minute too), and stored nowhere. A chain that cannot be read is named in the
// answer and left out of the total, which then says it is partial: never a zero.
//
// WHAT IS COUNTED, AND AT WHAT VALUE
//   - Solana, our pool program: every pool holding SOL, USDC or an island coin (BAYLA, BOBO,
//     SOY, BRAINLET, RIZZ: the pairing coins, pool-index.js), at twice that coin (the
//     highest-ranked one it holds, pool-index.js's rule). The two sides of a constant-product
//     pool are worth the same at its price.
//   - Solana, our range-pool program: the SOL, USDC and island coins it holds, and nothing for
//     any other coin. A range pool's price is whatever its depositors set, so valuing its
//     other side at that price would let anyone make the total say anything.
//   - Ethereum, Base and Robinhood: every pair our factories made (the first one, and the one
//     that charges to open a pool, where new pools open) that holds WETH, at twice it.
// Only those coins add dollars in a pool that holds one, so a junk token beside them adds
// nothing: the figure moves only when SOL, USDC, an island coin or ETH really sit in our pools.
//
// THE OUTSIDE PAIRS (owner, 2026-12-15: "i want to be able to pair any token with any token
// when opening a pool"): a Solana pool, on either program, that holds none of those coins.
//   - Each side counts on its own, at its coin's market price on Jupiter, by the same rule as
//     an island coin (PRICES below): only while Jupiter reports MARKET_DEPTH_USD or more of
//     liquidity beside the price. A side with no such price counts nothing. Never doubled:
//     doubling one side is pricing the other at our own pool's ratio, which anyone sets. So a
//     pool of one priced coin and one unpriced token is worth its priced side alone, and a pool
//     of two priced coins both sides at their market prices.
//   - Each such coin adds at most the liquidity Jupiter reports for it, all its pools together.
//     Anyone can mint a token, give it $5,000 of liquidity somewhere, and put a billion of it in
//     a pool here: at the market price that would be any figure they liked.
//   - At most MAX_OUTSIDE_COINS coins are priced a read (one Jupiter read of ids), those in the
//     most such pools first: anyone can open pools of new tokens, and Jupiter's key is shared by
//     the whole site. A coin past the cut counts nothing that minute.
//   - A token with no price is the normal case, not an outage, so it never makes the answer
//     partial. Jupiter not answering does: the pools it would value are left out and counted.
//   - Never named in `poolCoins`: a $200 pool of two coins we do not quote is no reason for the
//     swap to list either as ours.
//
// THE COINS WITH A $200 POOL (`poolCoins`, POOL_COIN_USD): each Solana pool's other coin, with
// the worth of its deepest pool here, for the swap's list of the venue's own coins. Read from the
// same vaults as the total, so it costs no call of its own. Left out of the answer while
// Jupiter cannot be read (PRICES below), so the browser keeps its last list.
//
// PRICES: SOL and ETH from Coinbase, then CoinGecko (the volume counter's spotPrice). USDC is
// a dollar. An island coin is valued at its market price on Jupiter (`readMarketPrices`, the
// read the staking pools use), never at a price in our own pools: anyone can open a pool here
// at any ratio, so one lopsided pool would set the total and could hand a junk token the $200
// mark. Only while Jupiter reports MARKET_DEPTH_USD or more of liquidity beside that price: a
// thinner market's price is cheap to push for the minute this answer is kept. A coin Jupiter
// has no price for, or too thin a market, or every island coin while Jupiter cannot be read,
// leaves the pools it would value out, and the answer says it is partial. (The staking pools
// below take Jupiter's price with no floor, as they did before.)
//
// WHAT IS STAKED, AND AT WHAT VALUE (owner 2026-10-30: the total left out the staking pools)
//   - Every staking pool we run, live or retired (a retired pool keeps what people staked until
//     they take it out), at the pool's own count of what was staked. Never its token balance:
//     a ladder or lighthouse pays its rewards out of the coin it holds.
//   - Each staked coin at its market price: Jupiter's on Solana, DefiLlama's on Ethereum and
//     Base. Not at a price in our own pools, staked BAYLA included: far more BAYLA is staked than
//     any of our pools holds, so a pool price one depositor can lean on would move the total by
//     far more than that deposit. A coin with no market price is left out and the answer says so.
//   - Not counted: the LP farm (its LP tokens are shares of one of our pairs, counted above).
//
// WHAT IS HELD AS NFTs, AND AT WHAT VALUE (owner 2026-11-13: NFT Lending is live and its
// locked value belongs in the total)
//   - Every NFT our Ethereum contracts hold for people: NFT Lending's loan contract (the
//     collateral of every open loan), its liquidator (collateral in a liquidation auction)
//     and the JBAC staking vault (JBAC escrowed for the staking boost). Read as each
//     contract's balance in each collection it can hold.
//   - Each NFT at its collection's floor on OpenSea (the cheapest listing), in ETH at today's
//     ETH price. Raising a floor means buying every cheaper listing, so it cannot be leaned
//     on cheaply. Not at the loan's size: a lender and a borrower can be one person, and
//     lending yourself WETH locks nothing. A collection with no floor is left out and the
//     answer says so.
//   - The WETH of a loan is not counted: it left the contract for the borrower's wallet.
import { base58 } from "@scure/base";
import { checkRateLimit, checkGlobalLimit } from "./ratelimit.js";
import { isOriginAllowed, isRequestOriginAllowed } from "./aggregator-proxy.js";
import { readBoundedText } from "./bodycap.js";
import { logSafe } from "./logSafe.js";
import { solanaRpcFetch } from "./solanaUpstreams.js";
import { CP_SWAP_PROGRAM, OFFSETS, POOL_DISCRIMINATOR_B58, POOL_STATE_LEN, QUOTE_COINS } from "./pool-index.js";
import { EVM_CHAINS, HYPEREVM_V3, PRICE_IDS_MAX, hyperEvmCounted, listV3Pools } from "../../scripts/lib/venue-volume-chain.mjs";
import { spotPrice } from "../../scripts/venue-volume.mjs";

/** The range-pool program and its PoolState, copied from src/lib/solana/clmm (a test pins them). */
export const RANGE_PROGRAM = "7ghzbbmq59QEbdweSzM1ggpeBH1Q2CyxZg4Tr2x8Aso";
export const RANGE_POOL_LEN = 1544;
export const RANGE_OFFSETS = Object.freeze({ tokenMint0: 73, tokenMint1: 105, tokenVault0: 137, tokenVault1: 169 });

/** The two Solana programs, each with where its pool keeps its mints and vaults. */
export const SOLANA_PROGRAMS = Object.freeze([
  Object.freeze({
    program: CP_SWAP_PROGRAM,
    size: POOL_STATE_LEN,
    mint0: OFFSETS.token0Mint,
    mint1: OFFSETS.token1Mint,
    vault0: OFFSETS.token0Vault,
    vault1: OFFSETS.token0Vault + 32,
    doubled: true,
  }),
  Object.freeze({
    program: RANGE_PROGRAM,
    size: RANGE_POOL_LEN,
    mint0: RANGE_OFFSETS.tokenMint0,
    mint1: RANGE_OFFSETS.tokenMint1,
    vault0: RANGE_OFFSETS.tokenVault0,
    vault1: RANGE_OFFSETS.tokenVault1,
    doubled: false,
  }),
]);
export const EVM_TVL_CHAINS = Object.freeze(["ethereum", "base", "robinhood"]);
/** The pool rows the answer names, in order: HyperEVM last, once its pools are deployed. */
export function tvlChainNames(hyperEvm = hyperEvmCounted()) {
  return ["solana", ...EVM_TVL_CHAINS, ...(hyperEvm ? ["hyperevm"] : [])];
}

/** The two Solana staking programs: where each pool account keeps its count of what is staked
 *  (a u64, after the 8-byte discriminator). Both keep the staked coin's mint at byte 10. */
export const STAKE_PROGRAMS = Object.freeze({
  // bayla-ladder's Pool.total_principal (src/lib/ladder/program.ts; a test pins it).
  ladder: Object.freeze({ program: "EJLP5GEJXEyPTdoKbGtp2xJiREJpE4DkHSWbVEs9FfUQ", discriminator: Object.freeze([241, 154, 109, 4, 17, 177, 109, 188]), staked: 243 }),
  // Streamflow's StakePool.total_stake (the SDK's own IDL; a test pins it).
  streamflow: Object.freeze({ program: "STAKEvGqQTtzJZH6BWDcbpzXXn2BBerPAgQ3EGLN2GH", discriminator: Object.freeze([121, 34, 206, 21, 79, 127, 255, 28]), staked: 203 }),
});
export const STAKE_MINT_OFFSET = 10;

const BAYLA_MINT = "7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump";

/**
 * BAYLA's liberation bar (owner, 2026-11-26: "a health bar ... as we move to flipping the pump fun
 * pool for Bayla"): the BAYLA in our BAYLA/SOL pools against the BAYLA in her graduated pump.fun pool
 * on PumpSwap, the deepest of her outside pools and itself BAYLA/SOL. Only SOL pools count (owner,
 * 2026-11-28: "only the bayla/sol pool needs to be liberated"): a trade of SOL for BAYLA weighs SOL
 * pools against each other, and her other pairings are not that market. Counted in BAYLA on both sides, never in dollars: at one
 * price, a constant-product pool's worth is twice its BAYLA, so the ratio is the depth ratio with no
 * price to lean on. The vault is the pool's `pool_base_token_account` (its account at byte 139), read
 * from mainnet 2026-11-26; every read checks the vault still belongs to the pool and holds BAYLA.
 */
export const PUMP_BAYLA_POOL = "8z52phbctYyW8FsMbbz9KeWY2n1W4ucGJc9vCsjYpK2n";
export const PUMP_BAYLA_VAULT = "aiPsDnrg1yfBAVZQmWgqiRi66kaWaiUFPQNfpjwT76U";

/** Every Solana staking pool, with the coin it takes (src/lib/bungalows.ts; a test pins the list). A pool
 *  listed here MUST exist on chain: one that does not read as its kind's pool fails the whole Solana sum. */
export const SOLANA_STAKE_POOLS = Object.freeze(
  [
    ["Bq6jovnQhayMjr5RqsezGMxgmF5851mqFAhX6LrsXTXV", "ladder", BAYLA_MINT], // BAYLA lock ladder
    ["EFWpSpH9rU6jGqpMPpo9VavMdBd64CdodakaJtCXEZ9f", "streamflow", BAYLA_MINT], // BAYLA lighthouse
    ["4WCpdeQ2pKLNECNDTXepwsdeePZPoNCp9AQqfACNGXPp", "streamflow", BAYLA_MINT], // BAYLA, retired
    ["PkwDYVNxyesAukE9STqRQL9H1pBpXbt1tVbiYVMX96w", "streamflow", "4nV5gNwwP68zUDat26ySChREqVaQaLudfJBkSgEzpump"], // BOBO
    ["5hgUVCWW4fwM7oq3SQyaj5ucVQFa2dQ4YqQc4JqrGXHj", "streamflow", "8zsZESzrGoYVi1dVH4QNWXJ2EfW4v287aEGNiDvQpump"], // SOY
    ["2qSZBzjpxKzhJWmyaoN5kP3XQxUikH3SQR5suXuQjkZR", "streamflow", "4XKGjKaKowFvL5sYwh2AKx72vj9iwC8MNvpL44E9pump"], // BRAINLET
    ["BZ1rGCD8G5kXyKkXxmNh2Xf92QLz4PUZitzauMEdxd5c", "streamflow", "5ad4puH6yDBoeCcrQfwV5s9bxvPnAeWDoYDj3uLyBS8k"], // RIZZ
    ["CX24Ti8vamGXAVF2T9bgJj3EfX627Na4tcXbfkaDz1pT", "ladder", "4nV5gNwwP68zUDat26ySChREqVaQaLudfJBkSgEzpump"], // BOBO lock ladder
    ["3woT5BZgznYQGvemUQmaKesbUmXJRWxaGUxAYkudSYBn", "ladder", "8zsZESzrGoYVi1dVH4QNWXJ2EfW4v287aEGNiDvQpump"], // SOY lock ladder
    ["9LunTnw1r4Xtjb86Cf9UeMTQMREmx3yc61CqzVLyBdGG", "ladder", "4XKGjKaKowFvL5sYwh2AKx72vj9iwC8MNvpL44E9pump"], // BRAINLET lock ladder
    ["AenisnJhCvL7cPz49T7UHhePvBi1bjhJAfY4bV2t1Hgw", "ladder", "5ad4puH6yDBoeCcrQfwV5s9bxvPnAeWDoYDj3uLyBS8k"], // RIZZ lock ladder
    ["9jFFoisaLGVFyHMCeM4F2sUoia9xuS5RjwJ5bjDd5uF4", "ladder", "5EXxJQ7cM7UmHiLbHWicT66RTtfM8AMqq4J3ibuhpump"], // btrumpet lock ladder (Call to Arms, a venue pool)
    ["Dkd19vJ3cgta3TrkghwNpskFBGHLQK54snr6uWGVqB5Z", "ladder", "J9zjM2nn4DBYpFy3qrReaUzY66g4EFMwLa61YSGCpump"], // BIG BRAIN lock ladder (Call to Arms, a venue pool)
  ].map(([pool, kind, mint]) => Object.freeze({ pool, kind, mint })),
);

const TOTAL_STAKED = "0x817b1cd2"; // TegridyStaking's totalStaked()
const TOTAL_SUPPLY = "0x18160ddd"; // a ladder's or lighthouse's totalSupply(): staked, never boosted
const TOWELI = "0x420698cfdeddea6bc78d59bc17798113ad278f9d";
/** Every EVM staking contract, with the coin it takes and how it counts what is staked
 *  (scripts/addresses.json; a test pins the list). */
export const EVM_STAKE_POOLS = Object.freeze(
  Object.fromEntries(
    Object.entries({
      ethereum: [
        ["0xcadc93e96de58ea554c71ca609974625615e046d", TOWELI, TOTAL_STAKED], // tegridy-staking
        ["0x044a925839ac3cec0bccc93d00230f39ffbeee44", TOWELI, TOTAL_STAKED], // legacy-staking-v1, withdraw-only
        ["0x626644523d34b84818df602c991b4a06789c4819", TOWELI, TOTAL_STAKED], // legacy-staking-v2, withdraw-only
        ["0xbe1905de5fcde60e13a9f1afa44befde1c5aaa1d", "0x6982508145454ce325ddbe47a25d4ec3d2311933", TOTAL_SUPPLY], // ladder-pepe
        ["0xdc0b34ce782029f30382f42097f6b33f0544329c", "0x6982508145454ce325ddbe47a25d4ec3d2311933", TOTAL_SUPPLY], // ladder-pepe-retired
        ["0xa43f3f1c4171a8c9a1be4dc6eaa9a16ab94f6c32", "0x6982508145454ce325ddbe47a25d4ec3d2311933", TOTAL_SUPPLY], // lighthouse-pepe, retired
      ],
      base: [
        ["0x55b72f09d31f43834bf7eba42f53a419a716f554", "0x2b5050f01d64fbb3e4ac44dc07f0732bfb5ecadf", TOTAL_SUPPLY], // ladder-qr
        ["0xdcc3a95a0921b83326157132b17770f02094c8e3", "0x2b5050f01d64fbb3e4ac44dc07f0732bfb5ecadf", TOTAL_SUPPLY], // ladder-qr-retired
        ["0x820246a4eb6e1ad7e571e8581bdb127020adb469", "0x2b5050f01d64fbb3e4ac44dc07f0732bfb5ecadf", TOTAL_SUPPLY], // lighthouse-qr, retired
        ["0xecb3c54488a2a0df764444f67b2df6b8ad4eadd6", "0xe3086852a4b125803c815a158249ae468a3254ca", TOTAL_SUPPLY], // ladder-mfer
        ["0x7288dbf43d3bdbfc439b6e8a47aef225d4816273", "0xe3086852a4b125803c815a158249ae468a3254ca", TOTAL_SUPPLY], // ladder-mfer-retired
        ["0x79ff1bdf7ed6b09c24d4766fb4a82aa28398b548", "0xe3086852a4b125803c815a158249ae468a3254ca", TOTAL_SUPPLY], // lighthouse-mfer, retired
        ["0xe6abc8aca0415afac426ec1242bb17afabe8dbcf", "0x22af33fe49fd1fa80c7149773dde5890d3c76f3b", TOTAL_SUPPLY], // ladder-bnkr
        ["0xe0a152ebc21891fd47a7dcd6018cfe3a64363178", "0x22af33fe49fd1fa80c7149773dde5890d3c76f3b", TOTAL_SUPPLY], // ladder-bnkr-retired
        ["0x2a5f65f4c74b1e49e77ae9a57e20fbdb0ced11d2", "0x22af33fe49fd1fa80c7149773dde5890d3c76f3b", TOTAL_SUPPLY], // lighthouse-bnkr, retired
        ["0x0acb93fcfd5b1950d94064998017a2601b36d7bb", "0x3ec2156d4c0a9cbdab4a016633b7bcf6a8d68ea2", TOTAL_SUPPLY], // ladder-drb
        ["0xb62bad165997e95c503044787b2dcc85dc6d83f1", "0x3ec2156d4c0a9cbdab4a016633b7bcf6a8d68ea2", TOTAL_SUPPLY], // ladder-drb-retired
        ["0xa2e7e7fae91846e4c92af7f4b43b24cdd9abf4f5", "0x3ec2156d4c0a9cbdab4a016633b7bcf6a8d68ea2", TOTAL_SUPPLY], // lighthouse-drb, retired
        ["0x3c339692ec7b3b96ad6f8fbeb5f5202164b44465", "0x3313338fe4bb2a166b81483bfcb2d4a6a1ebba8d", TOTAL_SUPPLY], // ladder-jbm
        ["0xa0d43ef39c4940e68b2f81d51e6316a45c136d93", "0x3313338fe4bb2a166b81483bfcb2d4a6a1ebba8d", TOTAL_SUPPLY], // ladder-jbm-retired
        ["0xf261940cdc04d8f2422345ff6091d6fa601541fa", "0x3313338fe4bb2a166b81483bfcb2d4a6a1ebba8d", TOTAL_SUPPLY], // lighthouse-jbm, retired
      ],
    }).map(([chain, rows]) => [chain, Object.freeze(rows.map(([address, token, staked]) => Object.freeze({ address, token, staked })))]),
  ),
);
/** The chains with staking, in the order the answer lists them. */
export const STAKE_CHAINS = Object.freeze(["solana", ...Object.keys(EVM_STAKE_POOLS)]);

/** The NFT collections NFT Lending takes, with their OpenSea slugs (src/lib/gondi/loanOffer.js; a test pins them). */
export const NFT_COLLECTIONS = Object.freeze({
  jbac: Object.freeze({ slug: "junglebay", address: "0xd37264c71e9af940e49795f0d3a8336afaafdda9" }),
  nakamigos: Object.freeze({ slug: "nakamigos", address: "0xd774557b647330c91bf44cfeab205095f7e6c367" }),
  gnss: Object.freeze({ slug: "gnssart", address: "0xa1de9f93c56c290c48849b1393b09eb616d55dbb" }),
});
/** Every Ethereum contract of ours that holds people's NFTs, with the collections it can hold (scripts/addresses.json; a test pins them). */
export const NFT_HOLDERS = Object.freeze(
  [
    ["0x4f2b53dae3edcf1b527c53d2c11a28ec5ac6d630", ["jbac", "nakamigos", "gnss"]], // gondi-loan: every open loan's collateral
    ["0xe61613035b85308f31e068bbc31257524ffe7fa6", ["jbac", "nakamigos", "gnss"]], // gondi-liquidator: collateral in a liquidation auction
    ["0x28317bf362d43b40fcecebf2390c43db558c3f14", ["jbac"]], // staking-jbac-vault: JBAC escrowed for the staking boost
  ].map(([holder, collections]) => Object.freeze({ holder, collections: Object.freeze(collections) })),
);
const BALANCE_OF = "0x70a08231"; // ERC-721 balanceOf(address)

/** More pools than this on one program, or pairs on one factory, reads as "could not read". */
export const MAX_POOLS = 5000;
export const MAX_PAIRS = 1000;

/**
 * A coin with at least this much in one of our Solana pools, at this file's value of that pool,
 * is in the answer's `poolCoins`: the swap lists it as a coin of ours (owner, 2026-11-01: "add
 * the tokens of the pairs above 200$ in liquidity in our pools as the verified token"). One pool
 * of that size, never pools added together: twenty $10 pools are not a $200 pair.
 */
export const POOL_COIN_USD = 200;
/** At most this many in the answer, deepest first. */
export const MAX_POOL_COINS = 100;
/**
 * An island coin's Jupiter price is used in a pool only while Jupiter reports at least this
 * much liquidity for the coin, in dollars (its `liquidity`, beside `usdPrice`). The depth bar of
 * spec 2026-11-14, section 5; the owner sets the number. VenueStats.tsx says it (a test pins it).
 */
export const MARKET_DEPTH_USD = 5_000;
const SCAN_CAP_BYTES = 8 * 1024 * 1024;
const RPC_TIMEOUT_MS = 8000;
const VAULT_CHUNK = 100;
const CACHE_MS = 60_000;
const PARTIAL_CACHE_MS = 15_000;
const RATE = { limit: 30, windowSec: 60, identifier: "venue-tvl" };
const GLOBAL = { limit: 60, windowSec: 60, identifier: "venue-tvl" };

/** The island's coins: every pairing coin after SOL and USDC, each at its market price (PRICES above). */
const ISLAND_MINTS = Object.freeze(QUOTE_COINS.slice(2).map((c) => c.mint));
/** The most outside coins priced a read (THE OUTSIDE PAIRS above): one Jupiter read's worth of ids, so at most one more read a minute. */
export const MAX_OUTSIDE_COINS = PRICE_IDS_MAX;
/** BAYLA's token program, as the pairing-coin table has it (readPumpBayla). */
const BAYLA_PROGRAM = QUOTE_COINS.find((c) => c.mint === BAYLA_MINT).program;

let cached = null; // { at, body }
let inflight = null;
const pairCache = new Map(); // chain -> [{ address, wethSide }], pairs never change once made
const priceCache = new Map(); // symbol, or chain:coin for a market price -> { at, usd }
const decimalsCache = new Map(); // chain:coin -> decimals, which never change

/** Tests only: forget every cached answer, pair, price and decimals. */
export function __resetVenueTvl() {
  cached = null;
  inflight = null;
  pairCache.clear();
  priceCache.clear();
  decimalsCache.clear();
}

async function solanaRpc(method, params, fetchImpl, capBytes = 1024 * 1024) {
  // The keyed upstream, then the spares when it cannot answer (solanaUpstreams.js).
  const res = await solanaRpcFetch(
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    },
    { fetchImpl, timeoutMs: RPC_TIMEOUT_MS },
  );
  if (!res.ok) throw new Error(`solana HTTP ${res.status}`);
  const { text, truncated } = await readBoundedText(res, capBytes);
  if (truncated) throw new Error("solana answer over cap");
  const parsed = JSON.parse(text);
  if (parsed?.error) throw new Error(`solana error ${String(parsed.error.code ?? "")}`);
  if (!parsed || !("result" in parsed)) throw new Error("solana answer carried no result");
  return parsed.result;
}

/** Every pool on one program: its two mints and two vaults. */
async function scanPrograms(layout, fetchImpl) {
  const start = Math.min(layout.mint0, layout.mint1, layout.vault0, layout.vault1);
  const length = Math.max(layout.mint0, layout.mint1, layout.vault0, layout.vault1) + 32 - start;
  const result = await solanaRpc(
    "getProgramAccounts",
    [
      layout.program,
      {
        encoding: "base64",
        commitment: "confirmed",
        dataSlice: { offset: start, length },
        filters: [{ dataSize: layout.size }, { memcmp: { offset: 0, bytes: POOL_DISCRIMINATOR_B58 } }],
      },
    ],
    fetchImpl,
    SCAN_CAP_BYTES,
  );
  if (!Array.isArray(result)) throw new Error("solana scan carried no list");
  if (result.length > MAX_POOLS) throw new Error(`more than ${MAX_POOLS} pools on ${layout.program}`);
  const key = (d, at) => base58.encode(Uint8Array.from(d.subarray(at - start, at - start + 32)));
  return result.map((item) => {
    const b64 = item?.account?.data?.[0];
    const d = typeof b64 === "string" ? Buffer.from(b64, "base64") : null;
    if (!d || d.length !== length) throw new Error("solana scan carried a wrong-sized slice");
    return {
      sides: [
        { mint: key(d, layout.mint0), vault: key(d, layout.vault0) },
        { mint: key(d, layout.mint1), vault: key(d, layout.vault1) },
      ],
    };
  });
}

/**
 * Each vault's balance in whole coins, checked to hold the coin under the coin's own token
 * program. An outside coin's program is not known here (`program: null`): its vault must be
 * under one of the two token programs, and hold the coin.
 */
async function readVaults(wanted, fetchImpl) {
  const keys = [...wanted.keys()];
  const out = new Map();
  for (let i = 0; i < keys.length; i += VAULT_CHUNK) {
    const chunk = keys.slice(i, i + VAULT_CHUNK);
    const r = await solanaRpc("getMultipleAccounts", [chunk, { encoding: "jsonParsed", commitment: "confirmed" }], fetchImpl);
    if (!Array.isArray(r?.value) || r.value.length !== chunk.length) throw new Error("solana vault answer has the wrong shape");
    r.value.forEach((acc, j) => {
      const coin = wanted.get(chunk[j]);
      const info = acc?.data?.parsed?.info;
      const amount = info?.tokenAmount?.amount;
      const decimals = info?.tokenAmount?.decimals;
      const programOk = coin.program === null ? TOKEN_PROGRAMS.has(acc?.owner) : acc?.owner === coin.program;
      if (!acc || !programOk || info?.mint !== coin.mint || typeof amount !== "string" || !/^\d+$/.test(amount) || !Number.isInteger(decimals)) {
        throw new Error(`vault ${chunk[j]} does not read as a ${coin.symbol} account`);
      }
      out.set(chunk[j], Number(amount) / 10 ** decimals);
    });
  }
  return out;
}

/**
 * The Solana side: both programs, valued. `{ usd, pools, unvalued, poolCoins }`, where
 * `unvalued` counts pools left out because an island coin had no market price. Throws when
 * any chain read failed; Jupiter not answering only leaves the island coins' pools out, and
 * makes `poolCoins` null: a list missing every coin priced in an island coin is not the list,
 * and the browser takes whatever list it reads as the whole one (poolCoins.ts). A coin Jupiter
 * answers with no price for is that coin's pools left off a list that is still sent.
 *
 * A pool priced in a delisted coin (a row's `delisted`, as quotes.ts has it: the pool is
 * withdraw-only, a swap in it is refused) still counts toward the total, the money is still in
 * it, but names no coin for `poolCoins`. `coins` is the pairing coins in rank order (tests only).
 *
 * A pool holding none of them is an outside pair (THE OUTSIDE PAIRS above): each side at its
 * coin's market price when it clears the depth bar, each coin at most its market's depth.
 */
export async function readSolana({ fetchImpl, priceOf, marketPrices, coins = QUOTE_COINS }) {
  const coinByMint = new Map(coins.map((c, rank) => [c.mint, { ...c, rank }]));
  const [sol, usdc] = coins;
  const islandMints = coins.slice(2).map((c) => c.mint);
  const programs = await Promise.all(SOLANA_PROGRAMS.map((layout) => scanPrograms(layout, fetchImpl)));
  // What each pool counts: the cp-swap pool its top coin, doubled; a range pool every coin.
  const counted = [];
  const wanted = new Map();
  const outside = []; // each outside pair's two sides, valued once their coins' prices are read
  const baylaSol = []; // the BAYLA vault of each BAYLA/SOL pool, on either program: the liberation bar's side
  programs.forEach((pools, p) => {
    const { doubled } = SOLANA_PROGRAMS[p];
    for (const pool of pools) {
      const coinSides = pool.sides.filter((s) => coinByMint.has(s.mint));
      if (!coinSides.length) {
        if (pool.sides[0].mint !== pool.sides[1].mint) outside.push(pool.sides);
        continue;
      }
      const baylaSide = pool.sides.find((s) => s.mint === BAYLA_MINT);
      if (baylaSide && pool.sides.some((s) => s.mint === sol.mint)) baylaSol.push(baylaSide.vault);
      // The coin the pool is priced in: the highest-ranked one it holds (pool-index.js's rule).
      const quote = coinSides.reduce((a, b) => (coinByMint.get(a.mint).rank <= coinByMint.get(b.mint).rank ? a : b));
      const sides = doubled ? [quote] : coinSides;
      // The pool's other coin, when it is not a pairing coin (SOL, USDC or an island coin): what
      // `poolCoins` names. None for a pool priced in a delisted coin.
      const token = coinByMint.get(quote.mint).delisted ? null : (pool.sides.find((s) => !coinByMint.has(s.mint))?.mint ?? null);
      counted.push({ sides, factor: doubled ? 2 : 1, token });
      // Every coin vault is read, though only `sides` is valued: a BAYLA/SOL pool is priced in SOL,
      // and her bar (`baylaSol`) counts its BAYLA side.
      for (const s of coinSides) wanted.set(s.vault, coinByMint.get(s.mint));
    }
  });
  const held = wanted.size ? await readVaults(wanted, fetchImpl) : new Map();
  // Each BAYLA/SOL vault is read above: both are pairing coins, so both sides of the pool are counted.
  const bayla = baylaSol.reduce((sum, vault) => sum + held.get(vault), 0);

  if (!counted.length && !outside.length) return { usd: 0, pools: 0, unvalued: 0, poolCoins: [], bayla };
  const usd = { [usdc.mint]: 1 };
  if (counted.length) usd[sol.mint] = await priceOf("SOL");
  // The outside coins priced this read: those in the most outside pairs first (THE OUTSIDE PAIRS above).
  const outsideAsked = outsideCoinsToPrice(outside);
  const depth = new Map(); // an outside coin -> the liquidity Jupiter reports for it
  // The island coins at their market price, asked only when a pool is valued in one, and
  // the outside coins in the same read. Jupiter failing nulls `poolCoins` only when an island
  // coin was asked, as before: a failure that cost only the outside pairs is theirs alone.
  const needIsland = counted.some((c) => c.sides.some((s) => !(s.mint in usd)));
  const priceIds = [...(needIsland ? islandMints : []), ...outsideAsked];
  let islandUnread = false;
  let outsideUnread = false;
  if (priceIds.length) {
    let market = new Map();
    try {
      market = await marketPrices("solana", priceIds);
    } catch (err) {
      islandUnread = needIsland;
      outsideUnread = true;
      console.error("[venue-tvl] island coin prices not read:", logSafe(err));
    }
    for (const mint of priceIds) {
      const m = market.get(mint);
      usd[mint] = m && m.liquidity >= MARKET_DEPTH_USD ? m.usd : null;
      if (m && m.liquidity >= MARKET_DEPTH_USD) depth.set(mint, m.liquidity);
    }
  }

  let total = 0;
  let unvalued = 0;
  const deepest = new Map(); // a pool's other coin -> its deepest pool's worth
  for (const c of counted) {
    const prices = c.sides.map((s) => usd[s.mint]);
    if (prices.some((v) => !(v > 0))) {
      unvalued++;
      continue;
    }
    const worth = c.factor * c.sides.reduce((sum, s, i) => sum + held.get(s.vault) * prices[i], 0);
    total += worth;
    if (c.token && worth >= POOL_COIN_USD && worth > (deepest.get(c.token) ?? 0)) deepest.set(c.token, worth);
  }
  const poolCoins = [...deepest]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, MAX_POOL_COINS)
    .map(([mint, worth]) => ({ mint, usd: Math.round(worth * 100) / 100 }));
  const out = await valueOutside(outside, outsideAsked, usd, depth, outsideUnread, fetchImpl);
  return { usd: total + out.usd, pools: counted.length - unvalued + out.pools, unvalued: unvalued + out.unvalued, poolCoins: islandUnread ? null : poolCoins, bayla };
}

/**
 * The outside coins to price, at most MAX_OUTSIDE_COINS: those in the most outside pairs
 * first, then by mint. Anyone can open pools of new tokens, so the order only decides which
 * coin a flood leaves unpriced, and an unpriced coin adds nothing: the cut can only lower the
 * total, never raise it.
 */
function outsideCoinsToPrice(outside) {
  const pools = new Map();
  for (const sides of outside) for (const s of sides) pools.set(s.mint, (pools.get(s.mint) ?? 0) + 1);
  return [...pools]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, MAX_OUTSIDE_COINS)
    .map(([mint]) => mint);
}

/**
 * The outside pairs, valued (THE OUTSIDE PAIRS above): `{ usd, pools, unvalued }`. A side
 * counts at its coin's market price when it has one (`usd`, already held to the depth bar),
 * never doubled; a side without one counts nothing. Each coin's dollars, all its pools
 * together, are at most its market's depth. Only priced sides' vaults are read. While Jupiter
 * could not be read (`unread`), every outside pair with a coin that was asked about is left
 * out and counted in `unvalued`. `pools` counts those with a priced side.
 */
async function valueOutside(outside, asked, usd, depth, unread, fetchImpl) {
  const askedSet = new Set(asked);
  const wanted = new Map();
  let pools = 0;
  let unvalued = 0;
  for (const sides of outside) {
    if (unread) {
      if (sides.some((s) => askedSet.has(s.mint))) unvalued++;
      continue;
    }
    const priced = sides.filter((s) => usd[s.mint] > 0);
    if (!priced.length) continue;
    pools++;
    for (const s of priced) wanted.set(s.vault, { symbol: s.mint, mint: s.mint, program: null });
  }
  if (!wanted.size) return { usd: 0, pools, unvalued };
  const held = await readVaults(wanted, fetchImpl);
  const byCoin = new Map();
  for (const [vault, coin] of wanted) byCoin.set(coin.mint, (byCoin.get(coin.mint) ?? 0) + held.get(vault) * usd[coin.mint]);
  let total = 0;
  for (const [mint, worth] of byCoin) total += Math.min(worth, depth.get(mint));
  return { usd: total, pools, unvalued };
}

/** The BAYLA in her pump.fun pool, in whole coins. Throws unless the vault is the pool's own BAYLA account. */
export async function readPumpBayla(fetchImpl) {
  const r = await solanaRpc("getMultipleAccounts", [[PUMP_BAYLA_VAULT], { encoding: "jsonParsed", commitment: "confirmed" }], fetchImpl);
  const acc = r?.value?.[0];
  const info = acc?.data?.parsed?.info;
  const amount = info?.tokenAmount?.amount;
  const decimals = info?.tokenAmount?.decimals;
  if (!acc || acc.owner !== BAYLA_PROGRAM || info?.mint !== BAYLA_MINT || info?.owner !== PUMP_BAYLA_POOL || typeof amount !== "string" || !/^\d+$/.test(amount) || !Number.isInteger(decimals)) {
    throw new Error(`vault ${PUMP_BAYLA_VAULT} does not read as the pump.fun pool's BAYLA`);
  }
  return Number(amount) / 10 ** decimals;
}

/** One eth_call over the chain's endpoints; the first that answers wins. */
function evmCall(rpcs, fetchImpl) {
  return async (to, data) => {
    let last = "";
    for (const url of rpcs) {
      try {
        const r = await fetchImpl(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data }, "latest"] }),
          signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
        });
        const j = r.ok ? await r.json() : null;
        if (typeof j?.result === "string" && /^0x[0-9a-fA-F]*$/.test(j.result) && j.result.length > 2) return j.result;
        last = j?.error ? JSON.stringify(j.error).slice(0, 120) : `HTTP ${r.status}`;
      } catch (e) {
        last = e?.message ?? String(e);
      }
    }
    throw new Error(`eth_call ${data.slice(0, 10)}: ${last}`);
  };
}

const word = (hex, k) => BigInt("0x" + hex.slice(2 + 64 * k, 2 + 64 * (k + 1)));
const addressOf = (hex) => "0x" + hex.slice(-40).toLowerCase();

/**
 * One EVM chain: every pair our factories made (the first one, and the one that charges to
 * open a pool) that holds WETH, at twice its WETH. Throws when any read failed.
 */
export async function readEvm(name, { fetchImpl, priceOf, chains = EVM_CHAINS }) {
  const chain = chains[name];
  const call = evmCall(chain.rpcs, fetchImpl);
  const weth = chain.weth?.toLowerCase() ?? null;
  const pairs = [];
  for (const factory of chain.factories) {
    const total = Number(word(await call(factory, "0x574f2ba3"), 0));
    if (total > MAX_PAIRS) throw new Error(`more than ${MAX_PAIRS} pairs on ${name}`);
    const key = `${name}:${factory.toLowerCase()}`;
    const made = pairCache.get(key)?.slice(0, total) ?? [];
    for (let i = made.length; i < total; i++) {
      const address = addressOf(await call(factory, "0x1e3dd18b" + i.toString(16).padStart(64, "0")));
      const [t0, t1] = await Promise.all([call(address, "0x0dfe1681"), call(address, "0xd21220a7")]);
      made.push({ address, wethSide: weth === addressOf(t0) ? 0 : weth === addressOf(t1) ? 1 : null });
    }
    pairCache.set(key, made);
    pairs.push(...made);
  }
  const priced = pairs.filter((p) => p.wethSide !== null);
  if (!priced.length) return { usd: 0, pools: 0, unvalued: 0 };
  const [ethUsd, reserves] = await Promise.all([priceOf("ETH"), Promise.all(priced.map((p) => call(p.address, "0x0902f1ac")))]);
  const wethHeld = reserves.reduce((sum, r, i) => sum + Number(word(r, priced[i].wethSide)) / 1e18, 0);
  return { usd: 2 * wethHeld * ethUsd, pools: priced.length, unvalued: 0 };
}

/**
 * HyperEVM, our Uniswap V3 pools: what each holds of WHYPE (at HYPE's price) and of the two
 * dollar coins (a dollar each), both sides. A V3 pool's two sides are not equal in worth, so
 * neither is doubled. Only listed coins are held by a listed pool, so every dollar here is one.
 */
export async function readHyperEvmTvl({ fetchImpl, priceOf, v3 = HYPEREVM_V3 }) {
  const ask = evmCall(v3.rpcs, fetchImpl);
  const call = (method, params) => ask(params[0].to, params[0].data);
  const pools = await listV3Pools(call, v3);
  if (!pools.length) return { usd: 0, pools: 0, unvalued: 0 };
  const held = (coin, pool) => ask(coin.address, "0x70a08231" + pool.slice(2).padStart(64, "0")).then((h) => word(h, 0));
  const sides = await Promise.all(pools.flatMap((p) => [p.coin0, p.coin1].map(async (coin) => ({ coin, raw: await held(coin, p.address) }))));
  const hype = sides.some((s) => s.coin.value === "HYPE" && s.raw > 0n) ? await priceOf("HYPE") : 0;
  const usd = sides.reduce((sum, s) => sum + (s.coin.value === "USD6" ? Number(s.raw) / 1e6 : (Number(s.raw) / 1e18) * hype), 0);
  return { usd, pools: pools.length, unvalued: 0 };
}

const TOKEN_PROGRAMS = new Set(["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"]);

/** Each staked amount in dollars: `{ usd, vaults, unvalued }`, where `unvalued` counts pools left out for want of a price. */
function valueStakes(stakes, prices) {
  let usd = 0;
  let unvalued = 0;
  for (const s of stakes) {
    const price = prices.get(s.coin)?.usd;
    if (!(price > 0)) unvalued++;
    else usd += (Number(s.raw) / 10 ** s.decimals) * price;
  }
  return { usd, vaults: stakes.length - unvalued, unvalued };
}

/** Solana's staking pools, each at its own count of what is staked. Throws when any read failed. */
export async function readSolanaStaking({ fetchImpl, marketPrices }) {
  const pools = SOLANA_STAKE_POOLS;
  const r = await solanaRpc("getMultipleAccounts", [pools.map((p) => p.pool), { encoding: "base64", commitment: "confirmed" }], fetchImpl);
  if (!Array.isArray(r?.value) || r.value.length !== pools.length) throw new Error("solana stake pool answer has the wrong shape");
  const stakes = pools
    .map((p, i) => {
      const { program, discriminator, staked } = STAKE_PROGRAMS[p.kind];
      const acc = r.value[i];
      const d = typeof acc?.data?.[0] === "string" ? Buffer.from(acc.data[0], "base64") : null;
      const mint = d && d.length >= staked + 8 ? base58.encode(Uint8Array.from(d.subarray(STAKE_MINT_OFFSET, STAKE_MINT_OFFSET + 32))) : null;
      if (acc?.owner !== program || mint !== p.mint || !discriminator.every((b, j) => d[j] === b)) {
        throw new Error(`stake pool ${p.pool} does not read as a ${p.kind} pool of its coin`);
      }
      return { coin: p.mint, raw: d.readBigUInt64LE(staked) };
    })
    .filter((s) => s.raw > 0n);
  const coins = [...new Set(stakes.map((s) => s.coin))];
  const unknown = coins.filter((m) => !decimalsCache.has(`solana:${m}`));
  if (unknown.length) {
    const m = await solanaRpc("getMultipleAccounts", [unknown, { encoding: "jsonParsed", commitment: "confirmed" }], fetchImpl);
    unknown.forEach((mint, j) => {
      const acc = m?.value?.[j];
      const decimals = acc?.data?.parsed?.info?.decimals;
      if (!TOKEN_PROGRAMS.has(acc?.owner) || acc?.data?.parsed?.type !== "mint" || !Number.isInteger(decimals)) throw new Error(`mint ${mint} does not read as a mint`);
      decimalsCache.set(`solana:${mint}`, decimals);
    });
  }
  for (const s of stakes) s.decimals = decimalsCache.get(`solana:${s.coin}`);
  return valueStakes(stakes, coins.length ? await marketPrices("solana", coins) : new Map());
}

/** One EVM chain's staking contracts, each at its own count of what is staked. Throws when any read failed. */
export async function readEvmStaking(name, { fetchImpl, marketPrices, chains = EVM_CHAINS }) {
  const call = evmCall(chains[name].rpcs, fetchImpl);
  const pools = EVM_STAKE_POOLS[name];
  const raws = await Promise.all(pools.map((p) => call(p.address, p.staked)));
  const stakes = pools.map((p, i) => ({ coin: p.token, raw: word(raws[i], 0) })).filter((s) => s.raw > 0n);
  const coins = [...new Set(stakes.map((s) => s.coin))];
  await Promise.all(
    coins
      .filter((t) => !decimalsCache.has(`${name}:${t}`))
      .map(async (t) => decimalsCache.set(`${name}:${t}`, Number(word(await call(t, "0x313ce567"), 0)))),
  );
  for (const s of stakes) s.decimals = decimalsCache.get(`${name}:${s.coin}`);
  return valueStakes(stakes, coins.length ? await marketPrices(name, coins) : new Map());
}

/**
 * The NFTs our Ethereum contracts hold: `{ usd, nfts, unvalued }`, each NFT at its
 * collection's floor on OpenSea in ETH, at today's ETH price. `unvalued` counts the
 * collections left out for want of a floor. Throws when a holding could not be read.
 */
export async function readNfts({ fetchImpl, priceOf, floorOf, chains = EVM_CHAINS }) {
  const call = evmCall(chains.ethereum.rpcs, fetchImpl);
  const reads = NFT_HOLDERS.flatMap(({ holder, collections }) => collections.map((key) => ({ holder, key })));
  const counts = await Promise.all(reads.map((r) => call(NFT_COLLECTIONS[r.key].address, BALANCE_OF + r.holder.slice(2).padStart(64, "0"))));
  const held = new Map();
  reads.forEach((r, i) => held.set(r.key, (held.get(r.key) ?? 0n) + word(counts[i], 0)));
  const owned = [...held].filter(([, n]) => n > 0n);
  if (!owned.length) return { usd: 0, nfts: 0, unvalued: 0 };
  const [ethUsd, floors] = await Promise.all([priceOf("ETH"), Promise.all(owned.map(([key]) => floorOf(NFT_COLLECTIONS[key].slug)))]);
  let usd = 0;
  let nfts = 0;
  let unvalued = 0;
  owned.forEach(([, n], i) => {
    if (!(floors[i] > 0)) return void unvalued++;
    usd += Number(n) * floors[i] * ethUsd;
    nfts += Number(n);
  });
  return { usd, nfts, unvalued };
}

/** A collection's floor on OpenSea in ETH, or null when it has none in ETH. Throws when OpenSea cannot be read. */
export async function readFloor(slug, fetchImpl) {
  const key = (process.env.OPENSEA_API_KEY || "").trim();
  const j = await fetchJson(`https://api.opensea.io/api/v2/collections/${encodeURIComponent(slug)}/stats`, fetchImpl, key ? { "x-api-key": key } : {});
  const floor = Number(j?.total?.floor_price);
  return j?.total?.floor_price_symbol === "ETH" && Number.isFinite(floor) && floor > 0 ? floor : null;
}

async function fetchJson(url, fetchImpl, headers = {}) {
  const res = await fetchImpl(url, { headers: { Accept: "application/json", ...headers }, signal: AbortSignal.timeout(RPC_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  const { text, truncated } = await readBoundedText(res, 256 * 1024);
  if (truncated) throw new Error(`answer from ${new URL(url).host} over cap`);
  return JSON.parse(text);
}

/**
 * Market prices in dollars for coins on one chain, each `{ usd, liquidity }`: Jupiter's on Solana
 * (the keyed host when its server-only key is set, as the swap proxy does; PRICE_IDS_MAX coins a
 * read), with the liquidity it reports beside each price (null when it reports none), and
 * DefiLlama's elsewhere (liquidity null). A coin with no price is missing from the map. Throws
 * when the source cannot be read.
 */
export async function readMarketPrices(chain, coins, fetchImpl) {
  const out = new Map();
  if (chain === "solana") {
    const key = (process.env.JUPITER_API_KEY || "").trim();
    const hosts = key ? [["https://api.jup.ag", { "x-api-key": key }], ["https://lite-api.jup.ag", {}]] : [["https://lite-api.jup.ag", {}]];
    for (let i = 0; i < coins.length; i += PRICE_IDS_MAX) {
      const turn = coins.slice(i, i + PRICE_IDS_MAX);
      let j = null;
      let last = null;
      for (const [host, headers] of hosts) {
        try {
          j = await fetchJson(`${host}/price/v3?ids=${turn.join(",")}`, fetchImpl, headers);
          break;
        } catch (e) {
          last = e;
        }
      }
      if (!j) throw last;
      for (const c of turn) {
        if (Number.isFinite(j?.[c]?.usdPrice)) out.set(c, { usd: j[c].usdPrice, liquidity: Number.isFinite(j[c].liquidity) ? j[c].liquidity : null });
      }
    }
    return out;
  }
  const j = await fetchJson(`https://coins.llama.fi/prices/current/${coins.map((c) => `${chain}:${c}`).join(",")}`, fetchImpl);
  for (const c of coins) if (Number.isFinite(j?.coins?.[`${chain}:${c}`]?.price)) out.set(c, { usd: j.coins[`${chain}:${c}`].price, liquidity: null });
  return out;
}

/** Every chain, read at once. Never throws: a chain that failed is `{ chain, read: false }`. */
export async function readVenueTvl({ fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  const priceOf = async (symbol) => {
    const hit = priceCache.get(symbol);
    if (hit && now - hit.at < CACHE_MS) return hit.usd;
    const usd = await spotPrice(symbol, fetchImpl);
    priceCache.set(symbol, { at: now, usd });
    return usd;
  };
  // One read per chain for the coins not priced in the last minute, shared by every reader of
  // this answer. On Solana it asks for every island coin at once, so the pools and the staking
  // pools spend one Jupiter call between them.
  const pending = new Map(); // chain:coin -> the read pricing it
  const marketPrices = async (chain, coins) => {
    const fresh = (c) => {
      const hit = priceCache.get(`${chain}:${c}`);
      return hit && now - hit.at < CACHE_MS;
    };
    const missing = [...new Set([...coins, ...(chain === "solana" ? ISLAND_MINTS : [])])].filter((c) => !fresh(c) && !pending.has(`${chain}:${c}`));
    if (missing.length) {
      const read = readMarketPrices(chain, missing, fetchImpl).then((got) => {
        for (const c of missing) priceCache.set(`${chain}:${c}`, { at: now, usd: got.get(c)?.usd ?? null, liquidity: got.get(c)?.liquidity ?? null });
      });
      read.catch(() => {}); // each reader awaiting it is told; nobody else need be
      for (const c of missing) pending.set(`${chain}:${c}`, read);
    }
    await Promise.all(coins.map((c) => pending.get(`${chain}:${c}`)));
    return new Map(
      coins.map((c) => {
        const { usd, liquidity } = priceCache.get(`${chain}:${c}`);
        return [c, { usd, liquidity }];
      }),
    );
  };
  const settle = (what, readers, count) =>
    Promise.all(
      readers.map(async ([chain, read]) => {
        try {
          const r = await read();
          return { chain, read: true, usd: Math.round(r.usd * 100) / 100, [count]: r[count], unvalued: r.unvalued };
        } catch (err) {
          console.error(`[venue-tvl] ${chain} ${what} not read:`, logSafe(err));
          return { chain, read: false };
        }
      }),
    );
  // The coins with a $200 pool, beside the total: unset while Solana's pools, or the island
  // coins' market prices, are not read (readSolana).
  let poolCoins = null;
  // BAYLA in our pools and in her pump.fun pool, beside the total: unset unless both were read.
  // The pump.fun pool is not ours, so its read failing never costs Solana's row.
  let baylaFlip = null;
  const solana = async () => {
    const [r, pump] = await Promise.all([
      readSolana({ fetchImpl, priceOf, marketPrices }),
      readPumpBayla(fetchImpl).catch((err) => {
        console.error("[venue-tvl] pump.fun BAYLA pool not read:", logSafe(err));
        return null;
      }),
    ]);
    poolCoins = r.poolCoins;
    // Whole coins, each rounded AGAINST us (ours down, hers up), so a fraction of a coin can
    // never lift the bar's figure or call the flip early.
    if (pump !== null && pump > 0) baylaFlip = { ours: Math.floor(r.bayla), pump: Math.ceil(pump) };
    return r;
  };
  // A floor read in the last minute is not read again.
  const floorOf = async (slug) => {
    const hit = priceCache.get(`floor:${slug}`);
    if (hit && now - hit.at < CACHE_MS) return hit.usd;
    const floor = await readFloor(slug, fetchImpl);
    priceCache.set(`floor:${slug}`, { at: now, usd: floor });
    return floor;
  };
  const [results, staking, nfts] = await Promise.all([
    settle("pools", [
      ["solana", solana],
      ...EVM_TVL_CHAINS.map((name) => [name, () => readEvm(name, { fetchImpl, priceOf })]),
      ...(hyperEvmCounted() ? [["hyperevm", () => readHyperEvmTvl({ fetchImpl, priceOf })]] : []),
    ], "pools"),
    settle("staking", [["solana", () => readSolanaStaking({ fetchImpl, marketPrices })], ...STAKE_CHAINS.slice(1).map((name) => [name, () => readEvmStaking(name, { fetchImpl, marketPrices })])], "vaults"),
    settle("nfts", [["ethereum", () => readNfts({ fetchImpl, priceOf, floorOf })]], "nfts"),
  ]);
  const parts = [...results, ...staking, ...nfts];
  if (!parts.some((r) => r.read)) return { state: "unread" };
  const whole = parts.every((r) => r.read && r.unvalued === 0);
  const usd = parts.reduce((sum, r) => sum + (r.read ? r.usd : 0), 0);
  return {
    state: whole ? "current" : "partial",
    usd: Math.round(usd * 100) / 100,
    chains: results,
    staking,
    nfts,
    ...(poolCoins ? { poolCoins } : {}),
    ...(baylaFlip ? { baylaFlip } : {}),
    readAt: new Date(now).toISOString(),
  };
}

function setCors(req, res) {
  const origin = req.headers?.origin || "";
  if (origin && isOriginAllowed(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

function send(res, body) {
  if (body.state === "unread") {
    res.setHeader("Cache-Control", "s-maxage=15");
    return res.status(502).json(body);
  }
  res.setHeader("Cache-Control", body.state === "current" ? "public, max-age=0, s-maxage=60, stale-while-revalidate=60" : "public, max-age=0, s-maxage=15");
  return res.status(200).json(body);
}

export async function handleVenueTvl(req, res, { fetchImpl = globalThis.fetch, nowMs = Date.now() } = {}) {
  setCors(req, res);
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  if (!isRequestOriginAllowed(req)) return res.status(403).json({ error: "Origin not allowed" });

  const ttl = cached?.body.state === "current" ? CACHE_MS : PARTIAL_CACHE_MS;
  if (cached && nowMs - cached.at < ttl) return send(res, cached.body);
  // Charged only when the chains are read; one read at a time per instance, shared by everyone waiting.
  if (!(await checkRateLimit(req, res, RATE))) return;
  if (!inflight && !(await checkGlobalLimit(res, GLOBAL))) return;
  inflight ??= readVenueTvl({ fetchImpl, now: nowMs })
    .then((body) => {
      if (body.state !== "unread") cached = { at: nowMs, body };
      return body;
    })
    .finally(() => {
      inflight = null;
    });
  return send(res, await inflight);
}
