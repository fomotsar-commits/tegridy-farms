// ?resource=venue-tvl: what our pools hold and what is staked with us on every chain, for the
// home page. The rules under test are the ones a visitor relies on: only SOL, USDC, the island's
// coins and ETH add dollars in a pool (so a pile of worthless pools adds nothing), an island coin
// counts at its market price and never at a price in our own pools, a range pool's own price is
// never trusted, a staking pool counts at its own count of what is staked and its coin at the
// market's price, a chain that cannot be read is named and left out instead of counted as zero,
// and a good answer is cached so a visitor costs the chains nothing.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { base58 } from "@scure/base";
import STAKE_POOL_IDL from "@streamflow/staking/solana/idl/stake_pool.json";
import { toFunctionSelector } from "viem";
import { EVM_CHAINS, HYPEREVM_V3 } from "../../../scripts/lib/venue-volume-chain.mjs";
import REGISTRY from "../../../scripts/addresses.json";
import { POOL_DISCRIMINATOR_B58, POOL_STATE_LEN, QUOTE_COINS } from "../pool-index.js";
import { RANGE_PROGRAM_ADDRESS } from "../../../src/lib/solana/clmm/programId.ts";
import { ACCOUNT_POOL_STATE, POOL_STATE_LEN as RANGE_LEN_TS, POOL_STATE_OFFSETS } from "../../../src/lib/solana/clmm/program.ts";
import { ACCOUNT_DISCRIMINATOR, POOL_SIZE as LADDER_POOL_SIZE, decodeLadderPool } from "../../../src/lib/ladder/program.ts";
import { BUNGALOWS, ISLAND_READ_POOLS, RETIRED_STAKE_POOLS, ROOM_LADDER_POOLS, VENUE_LADDER_POOLS } from "../../../src/lib/bungalows.ts";

vi.mock("../ratelimit.js", () => ({
  checkRateLimit: vi.fn(async () => true),
  checkGlobalLimit: vi.fn(async () => true),
}));

const {
  handleVenueTvl,
  readVenueTvl,
  readSolana,
  readMarketPrices,
  __resetVenueTvl,
  RANGE_PROGRAM,
  RANGE_POOL_LEN,
  RANGE_OFFSETS,
  SOLANA_PROGRAMS,
  STAKE_PROGRAMS,
  STAKE_MINT_OFFSET,
  SOLANA_STAKE_POOLS,
  EVM_STAKE_POOLS,
  STAKE_CHAINS,
  NFT_COLLECTIONS,
  NFT_HOLDERS,
  MARKET_DEPTH_USD,
  MAX_OUTSIDE_COINS,
  PUMP_BAYLA_POOL,
  PUMP_BAYLA_VAULT,
} = await import("../venueTvl.js");
const { SOL_BASKET } = await import("../../../src/lib/islandBasket.ts");

const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const BAYLA = "7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump";
const BOBO = "4nV5gNwwP68zUDat26ySChREqVaQaLudfJBkSgEzpump";
const BTRUMPET = "5EXxJQ7cM7UmHiLbHWicT66RTtfM8AMqq4J3ibuhpump"; // Token-2022, like BAYLA
const BIG_BRAIN = "J9zjM2nn4DBYpFy3qrReaUzY66g4EFMwLa61YSGCpump"; // classic SPL, like the four rooms
const SOY = "8zsZESzrGoYVi1dVH4QNWXJ2EfW4v287aEGNiDvQpump";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const key = (n) => base58.encode(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? n : 7)));
const JUNK = key(1);
const MEME = key(2);
const [CP, RANGE] = SOLANA_PROGRAMS;
const NOW = Date.parse("2026-10-25T02:00:00Z");

/** A fake world: Solana pools and vaults, EVM pairs, every staking pool (nothing staked), and prices. */
function world() {
  const w = { pools: { [CP.program]: [], [RANGE.program]: [] }, vaults: new Map(), pairs: {}, opening: {}, sol: 100, eth: 2000, down: new Set(), calls: [] };
  // NFTs: each holder's count in each collection (`${collection}:${holder}`), and OpenSea's floors by slug.
  w.nfts = new Map();
  w.floors = {};
  w.floorCalls = [];
  // Staking: each pool's account, each EVM contract's count, the mints, and the market's prices.
  w.stakes = new Map(
    SOLANA_STAKE_POOLS.map((p) => {
      const { program, discriminator, staked } = STAKE_PROGRAMS[p.kind];
      const d = Buffer.alloc(p.kind === "ladder" ? LADDER_POOL_SIZE : 296);
      Buffer.from(discriminator).copy(d, 0);
      Buffer.from(base58.decode(p.mint)).copy(d, STAKE_MINT_OFFSET);
      return [p.pool, { owner: program, data: d, at: staked }];
    }),
  );
  w.stake = (pool, raw) => w.stakes.get(pool).data.writeBigUInt64LE(BigInt(raw), w.stakes.get(pool).at);
  w.mints = new Map(SOLANA_STAKE_POOLS.map((p) => [p.mint, { owner: p.mint === BAYLA || p.mint === BTRUMPET ? TOKEN22 : TOKEN, decimals: 6 }]));
  w.evmStakes = {};
  w.jup = {};
  // The liquidity Jupiter reports beside each price: deep by default; set to undefined for none at all.
  w.depth = {};
  w.llama = {};
  w.priceCalls = [];
  let n = 10;
  w.pool = (layout, [mint0, amount0], [mint1, amount1]) => {
    const d = Buffer.alloc(layout.size);
    Buffer.from(base58.decode(POOL_DISCRIMINATOR_B58)).copy(d, 0);
    const vault0 = key(n++);
    const vault1 = key(n++);
    for (const [at, k] of [[layout.mint0, mint0], [layout.mint1, mint1], [layout.vault0, vault0], [layout.vault1, vault1]]) Buffer.from(base58.decode(k)).copy(d, at);
    w.pools[layout.program].push({ pubkey: key(n++), data: d });
    const dec = (m) => (m === SOL ? 9 : 6);
    w.vaults.set(vault0, { owner: mint0 === BAYLA ? TOKEN22 : TOKEN, mint: mint0, amount: BigInt(Math.round(amount0 * 10 ** dec(mint0))), decimals: dec(mint0) });
    w.vaults.set(vault1, { owner: mint1 === BAYLA ? TOKEN22 : TOKEN, mint: mint1, amount: BigInt(Math.round(amount1 * 10 ** dec(mint1))), decimals: dec(mint1) });
    return { vault0, vault1 };
  };
  const json = (body) => new Response(JSON.stringify(body), { status: 200 });
  const word = (v) => BigInt(v).toString(16).padStart(64, "0");
  const chainOf = new Map(Object.entries(EVM_CHAINS).flatMap(([name, c]) => c.rpcs.map((u) => [u, name])));
  w.fetchImpl = vi.fn(async (url, init = {}) => {
    const u = String(url);
    const { host, pathname, search } = new URL(u);
    if (host === "api.coinbase.com") return json({ data: { amount: String(pathname.includes("SOL-USD") ? w.sol : w.eth) } });
    if (host === "api.opensea.io") {
      const slug = pathname.split("/")[4];
      w.floorCalls.push({ slug, headers: init.headers ?? {} });
      if (w.down.has(host)) return new Response("busy", { status: 429 });
      return json({ total: { floor_price: w.floors[slug] ?? null, floor_price_symbol: slug in w.floors ? "ETH" : "" } });
    }
    if (host === "api.coingecko.com") return json(search.includes("ids=solana") ? { solana: { usd: w.sol } } : { ethereum: { usd: w.eth } });
    if (host === "api.jup.ag" || host === "lite-api.jup.ag" || host === "coins.llama.fi") {
      w.priceCalls.push({ url: u, headers: init.headers ?? {} });
      if (w.down.has(host)) return new Response("busy", { status: 429 });
      if (host === "coins.llama.fi") {
        const asked = decodeURIComponent(pathname.slice("/prices/current/".length)).split(",");
        return json({ coins: Object.fromEntries(asked.filter((k) => k in w.llama).map((k) => [k, { price: w.llama[k], confidence: 0.99 }])) });
      }
      const ids = new URL(u).searchParams.get("ids").split(",");
      const depth = (m) => (m in w.depth ? (w.depth[m] === undefined ? {} : { liquidity: w.depth[m] }) : { liquidity: 1e6 });
      return json(Object.fromEntries(ids.filter((m) => m in w.jup).map((m) => [m, { usdPrice: w.jup[m], ...depth(m) }])));
    }
    const body = JSON.parse(init.body);
    w.calls.push(body.method);
    if (u === "https://sol.test") {
      if (w.down.has("solana")) return new Response("busy", { status: 503 });
      if (body.method === "getProgramAccounts") {
        const [program, { dataSlice, filters }] = body.params;
        expect(filters).toContainEqual({ memcmp: { offset: 0, bytes: POOL_DISCRIMINATOR_B58 } });
        const size = filters.find((f) => f.dataSize).dataSize;
        return json({
          result: w.pools[program]
            .filter((p) => p.data.length === size)
            .map((p) => ({ pubkey: p.pubkey, account: { data: [p.data.subarray(dataSlice.offset, dataSlice.offset + dataSlice.length).toString("base64"), "base64"] } })),
        });
      }
      if (body.method === "getMultipleAccounts") {
        const [keys, { encoding }] = body.params;
        return json({
          result: {
            value: keys.map((k) => {
              const s = w.stakes.get(k);
              if (encoding === "base64") return s ? { owner: s.owner, data: [s.data.toString("base64"), "base64"] } : null;
              const m = w.mints.get(k);
              if (m) return { owner: m.owner, data: { parsed: { type: "mint", info: { decimals: m.decimals } } } };
              const v = w.vaults.get(k);
              return v ? { owner: v.owner, data: { parsed: { info: { mint: v.mint, owner: v.authority, tokenAmount: { amount: String(v.amount), decimals: v.decimals } } } } } : null;
            }),
          },
        });
      }
    }
    // HyperEVM (deployed 2026-11-25): our V3 factory, which has opened no pool yet, so every
    // getPool answers the zero address and the row reads $0 from 0 pools.
    if (HYPEREVM_V3.rpcs.includes(u) && body.method === "eth_call") {
      if (w.down.has("hyperevm")) return new Response("busy", { status: 503 });
      const { to, data } = body.params[0];
      if (to.toLowerCase() === HYPEREVM_V3.factory.toLowerCase() && data.startsWith("0x1698ee82")) return json({ result: "0x" + word(0) });
    }
    const chain = chainOf.get(u);
    if (chain && body.method === "eth_call") {
      if (w.down.has(chain)) return new Response("busy", { status: 503 });
      const { to, data } = body.params[0];
      const c = EVM_CHAINS[chain];
      const made = [w.pairs[chain] ?? [], w.opening[chain] ?? []];
      const f = c.factories.indexOf(to);
      if (f >= 0 && data === "0x574f2ba3") return json({ result: "0x" + word(made[f].length) });
      if (f >= 0 && data.startsWith("0x1e3dd18b")) return json({ result: "0x" + word(BigInt(made[f][Number("0x" + data.slice(10))].address)) });
      const pair = made.flat().find((p) => p.address === to);
      if (pair && data === "0x0dfe1681") return json({ result: "0x" + word(BigInt(pair.t0)) });
      if (pair && data === "0xd21220a7") return json({ result: "0x" + word(BigInt(pair.t1)) });
      if (pair && data === "0x0902f1ac") return json({ result: "0x" + word(pair.r0) + word(pair.r1) + word(0) });
      const stake = EVM_STAKE_POOLS[chain]?.find((p) => p.address === to);
      if (stake && data === stake.staked) return json({ result: "0x" + word(w.evmStakes[to] ?? 0n) });
      if (data === toFunctionSelector("decimals()")) return json({ result: "0x" + word(18) });
      if (chain === "ethereum" && data.startsWith(toFunctionSelector("balanceOf(address)")) && Object.values(NFT_COLLECTIONS).some((n) => n.address === to)) {
        return json({ result: "0x" + word(w.nfts.get(`${to}:0x${data.slice(-40)}`) ?? 0) });
      }
    }
    return new Response("not found", { status: 404 });
  });
  return w;
}
const pair = (address, t0, t1, r0, r1) => ({ address, t0, t1, r0, r1 });
const chain = (body, name) => body.chains.find((c) => c.chain === name);
const staked = (body, name) => body.staking.find((c) => c.chain === name);

beforeEach(() => {
  __resetVenueTvl();
  process.env.SOLANA_RPC_URL = "https://sol.test";
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  delete process.env.SOLANA_RPC_URL;
  vi.restoreAllMocks();
});

describe("the range-pool program, as copied from src/lib/solana/clmm", () => {
  it("is the deployed program, with its PoolState size, mints, vaults and discriminator", () => {
    expect(RANGE_PROGRAM).toBe(RANGE_PROGRAM_ADDRESS);
    expect(RANGE_POOL_LEN).toBe(RANGE_LEN_TS);
    expect(RANGE_OFFSETS).toEqual({
      tokenMint0: POOL_STATE_OFFSETS.tokenMint0,
      tokenMint1: POOL_STATE_OFFSETS.tokenMint1,
      tokenVault0: POOL_STATE_OFFSETS.tokenVault0,
      tokenVault1: POOL_STATE_OFFSETS.tokenVault1,
    });
    // One discriminator filter serves both programs: both name the account PoolState.
    expect(base58.encode(ACCOUNT_POOL_STATE)).toBe(POOL_DISCRIMINATOR_B58);
    expect(CP.size).toBe(POOL_STATE_LEN);
  });
});

describe("Solana: only SOL, USDC and the island's coins add dollars", () => {
  it("values a pool at twice its top coin, and BAYLA at its market price on Jupiter, never at a price in our pools", async () => {
    const w = world();
    w.jup[BAYLA] = 0.5;
    w.pool(CP, [SOL, 2], [MEME, 1_000_000]); // 2 SOL: $400
    w.pool(CP, [USDC, 50], [MEME, 9_000]); // 50 USDC: $100
    w.pool(CP, [SOL, 10], [BAYLA, 1_000]); // twice its SOL: $2,000; the $1 it says BAYLA is worth is never used
    w.pool(CP, [SOL, 1], [BAYLA, 10]); // twice its SOL: $200
    w.pool(CP, [BAYLA, 30], [MEME, 5]); // 30 BAYLA at Jupiter's $0.50: $30
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "solana")).toEqual({ chain: "solana", read: true, usd: 2730, pools: 5, unvalued: 0 });
  });

  it("values every other island coin the same way: BOBO at its market price, and a pool of two island coins at twice its higher-ranked one", async () => {
    const w = world();
    w.jup[BAYLA] = 1;
    w.jup[BOBO] = 0.05;
    w.pool(CP, [SOL, 10], [BAYLA, 1_000]); // $2,000
    w.pool(CP, [USDC, 20], [BOBO, 400]); // $40
    w.pool(CP, [SOL, 1], [BOBO, 4_000]); // $200; the $0.025 it says BOBO is worth is never used
    w.pool(CP, [BOBO, 1_000], [MEME, 5]); // 1,000 BOBO at $0.05: $100
    w.pool(CP, [BAYLA, 10], [BOBO, 100]); // two island coins: twice its BAYLA, $20; its BOBO side counts nothing
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "solana")).toEqual({ chain: "solana", read: true, usd: 2360, pools: 5, unvalued: 0 });
  });

  it("leaves out the pools an island coin would value while Jupiter has no price for it, whatever our pools say, and says so", async () => {
    const w = world();
    w.jup[BOBO] = 0.05;
    w.pool(CP, [SOL, 10], [BAYLA, 1_000]); // a SOL pool, $2,000, whatever BAYLA is worth
    w.pool(CP, [USDC, 20], [BOBO, 400]); // $40
    w.pool(CP, [BOBO, 1_000], [MEME, 5]); // $100
    w.pool(CP, [BAYLA, 30], [MEME, 5]); // BAYLA has no market price: left out, though our pool above says $2
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "solana")).toEqual({ chain: "solana", read: true, usd: 2140, pools: 3, unvalued: 1 });
    expect(body.state).toBe("partial");
  });

  // Anyone can open a pool here at any ratio. Priced from our own pools, 0.01 SOL against 0.0001
  // BAYLA said BAYLA was worth $10,000, so one BAYLA beside a junk token was a $20,000 pool:
  // on the home page's total, and the junk token on the swap's list of our coins.
  it("a lopsided pool of ours moves neither the total nor the $200 mark", async () => {
    const w = world();
    w.jup[BAYLA] = 0.001;
    w.pool(CP, [SOL, 0.01], [BAYLA, 0.0001]); // twice its SOL: $2
    w.pool(CP, [BAYLA, 1], [JUNK, 1e9]); // 1 BAYLA at Jupiter's $0.001: $0.002
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "solana")).toEqual({ chain: "solana", read: true, usd: 2, pools: 2, unvalued: 0 });
    expect(body.usd).toBe(2);
    expect(body.poolCoins).toEqual([]);
  });

  it("still counts the SOL and USDC pools when Jupiter cannot be read, and leaves out the island coins' with the answer partial", async () => {
    const w = world();
    w.down.add("lite-api.jup.ag");
    w.pool(CP, [SOL, 1], [MEME, 5]); // $200
    w.pool(CP, [SOL, 10], [BAYLA, 1_000]); // twice its SOL: $2,000
    w.pool(CP, [BAYLA, 30], [MEME, 5]); // no market price could be read: left out
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "solana")).toEqual({ chain: "solana", read: true, usd: 2200, pools: 2, unvalued: 1 });
    expect(body.state).toBe("partial");
  });

  it("asks Jupiter once for the island coins, for the pools and the staking pools together", async () => {
    const w = world();
    w.jup[BAYLA] = 0.25;
    w.jup[BOBO] = 0.05;
    w.pool(CP, [BAYLA, 40], [MEME, 5]); // 40 BAYLA: $20
    w.stake(SOLANA_STAKE_POOLS[0].pool, 4_000_000n); // 4 BAYLA: $1
    const bobo = SOLANA_STAKE_POOLS.find((p) => p.mint === BOBO);
    w.stake(bobo.pool, 20_000_000n); // 20 BOBO: $1
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "solana")).toMatchObject({ read: true, usd: 20, unvalued: 0 });
    expect(staked(body, "solana")).toMatchObject({ read: true, usd: 2, unvalued: 0 });
    expect(w.priceCalls.filter((c) => c.url.includes("/price/v3"))).toHaveLength(1);
  });

  it("names each coin with one pool worth $200 or more, at its deepest pool, deepest first", async () => {
    const w = world();
    const BIG = key(3);
    const SMALL = key(4);
    w.pool(CP, [SOL, 2], [MEME, 1_000_000]); // $400
    w.pool(CP, [SOL, 3], [MEME, 1]); // $600: MEME's deepest
    w.pool(CP, [USDC, 99], [SMALL, 5]); // $198: under the line
    w.pool(CP, [USDC, 99], [SMALL, 5]); // two small pools are not one $200 pool
    w.pool(CP, [SOL, 10], [BAYLA, 1_000]); // a coin/coin pool names no coin
    w.pool(RANGE, [SOL, 5], [BIG, 1e9]); // a range pool at its SOL only: $500
    w.pool(CP, [JUNK, 1e12], [MEME, 1e12]); // no coin: worth nothing here
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(body.poolCoins).toEqual([{ mint: MEME, usd: 600 }, { mint: BIG, usd: 500 }]);
  });

  // The browser takes whatever list it reads as the whole list (poolCoins.ts). Jupiter not
  // answering left every coin priced in an island coin off it, for minutes, on a read that failed.
  it("sends no $200 list at all while Jupiter cannot be read, never a shorter one", async () => {
    const w = world();
    w.down.add("lite-api.jup.ag");
    w.pool(CP, [SOL, 1], [MEME, 5]); // $200, whatever Jupiter says
    w.pool(CP, [BAYLA, 1e6], [JUNK, 5]); // the pool this answer could not value
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "solana")).toMatchObject({ read: true, usd: 200, unvalued: 1 });
    expect(body.state).toBe("partial");
    expect("poolCoins" in body).toBe(false);
  });

  it("still sends the list when Jupiter answers with no price for a coin: that coin's pools are left off it", async () => {
    const w = world();
    w.jup[BOBO] = 0.05; // BAYLA has none
    w.pool(CP, [SOL, 1], [MEME, 5]); // $200
    w.pool(CP, [BAYLA, 1e6], [JUNK, 5]); // left out: BAYLA has no market price
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(body.state).toBe("partial");
    expect(body.poolCoins).toEqual([{ mint: MEME, usd: 200 }]);
  });

  it("names no coin while Solana's pools are not read", async () => {
    const w = world();
    const { vault0 } = w.pool(CP, [SOL, 5], [MEME, 5]);
    w.vaults.set(vault0, { ...w.vaults.get(vault0), mint: JUNK });
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(body.poolCoins).toBeUndefined();
  });

  it("adds nothing for a pool that holds no coin, and does not read its vaults", async () => {
    const w = world();
    const junk = w.pool(CP, [JUNK, 1e12], [MEME, 1e12]);
    w.pool(CP, [SOL, 1], [MEME, 5]);
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "solana")).toMatchObject({ read: true, usd: 200, pools: 1 });
    const asked = w.fetchImpl.mock.calls.filter(([, i]) => i?.body?.includes("getMultipleAccounts")).flatMap(([, i]) => JSON.parse(i.body).params[0]);
    expect(asked).not.toContain(junk.vault0);
    expect(asked).not.toContain(junk.vault1);
  });

  it("counts a range pool's coins only, never its other side at the pool's own price", async () => {
    const w = world();
    w.pool(RANGE, [SOL, 3], [JUNK, 1e9]); // 3 SOL: $300, whatever the junk is "worth"
    w.pool(RANGE, [SOL, 1], [USDC, 40]); // both sides coins: $140
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "solana")).toMatchObject({ read: true, usd: 440, pools: 2 });
  });

  it("leaves out the pools BAYLA would value when Jupiter has no price for BAYLA, and says so", async () => {
    const w = world();
    w.pool(CP, [SOL, 1], [MEME, 5]);
    w.pool(CP, [BAYLA, 30], [MEME, 5]);
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "solana")).toMatchObject({ read: true, usd: 200, pools: 1, unvalued: 1 });
    expect(body.state).toBe("partial");
  });

  // A thin market's price is cheap to push for a minute, and every pool priced in that coin
  // would move the total and the $200 mark with it (spec 2026-11-14, sections 5 and 6).
  it("prices an island coin only while Jupiter reports MARKET_DEPTH_USD or more of liquidity for it", async () => {
    const w = world();
    const BIG = key(3);
    w.jup[BAYLA] = 1;
    w.depth[BAYLA] = MARKET_DEPTH_USD - 0.01; // just under the floor: left out
    w.jup[BOBO] = 1;
    w.depth[BOBO] = MARKET_DEPTH_USD; // at the floor: counted
    w.jup[SOY] = 1;
    w.depth[SOY] = undefined; // no figure at all: left out
    w.pool(CP, [BAYLA, 300], [MEME, 5]); // would be $600
    w.pool(CP, [BOBO, 150], [BIG, 5]); // $300
    w.pool(CP, [SOY, 300], [JUNK, 5]); // would be $600
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "solana")).toEqual({ chain: "solana", read: true, usd: 300, pools: 1, unvalued: 2 });
    expect(body.state).toBe("partial");
    expect(body.poolCoins).toEqual([{ mint: BIG, usd: 300 }]);
  });

  it("names the floor in the home page's small print", () => {
    const text = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "src", "components", "VenueStats.tsx"), "utf8");
    expect(text).toContain(`$${MARKET_DEPTH_USD.toLocaleString("en-US")} or more of liquidity`);
  });

  // A delisted coin's pools are withdraw-only (quotes.ts `delisted`): a swap in them is refused,
  // so the swap must not list a token as ours on the strength of one.
  it("names no coin for a pool priced in a delisted coin, though the money in it still counts", async () => {
    const w = world();
    const BIG = key(3);
    const coins = QUOTE_COINS.map((c) => (c.mint === BOBO ? { ...c, delisted: true } : c));
    w.pool(CP, [BOBO, 1_000], [MEME, 5]); // twice 1,000 BOBO at $1: $2,000, priced in a delisted coin
    w.pool(RANGE, [BOBO, 500], [JUNK, 5]); // 500 BOBO: $500, priced in it too
    w.pool(CP, [SOL, 1], [BIG, 5]); // $200, priced in SOL
    const marketPrices = async (_chain, mints) => new Map(mints.map((m) => [m, { usd: 1, liquidity: 1e6 }]));
    const r = await readSolana({ fetchImpl: w.fetchImpl, priceOf: async () => 100, marketPrices, coins });
    expect(r).toMatchObject({ usd: 2700, pools: 3, unvalued: 0 });
    expect(r.poolCoins).toEqual([{ mint: BIG, usd: 200 }]);
  });

  it("leaves out the pools of an island coin Jupiter prices at zero, never counting them at $0, and says so", async () => {
    const w = world();
    w.jup[BAYLA] = 0;
    w.pool(CP, [SOL, 1], [MEME, 5]); // $200
    w.pool(CP, [BAYLA, 30], [MEME, 5]); // a price of 0 is no price
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "solana")).toMatchObject({ read: true, usd: 200, pools: 1, unvalued: 1 });
    expect(body.state).toBe("partial");
  });

  it("reads a vault that does not hold its coin as unread, never as a number", async () => {
    const w = world();
    const { vault0 } = w.pool(CP, [SOL, 1], [MEME, 5]);
    w.vaults.set(vault0, { ...w.vaults.get(vault0), mint: JUNK });
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "solana")).toEqual({ chain: "solana", read: false });
    w.vaults.set(vault0, { ...w.vaults.get(vault0), mint: SOL, owner: TOKEN22 });
    __resetVenueTvl();
    expect(chain(await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW }), "solana")).toEqual({ chain: "solana", read: false });
  });
});

// Any two tokens (owner, 2026-12-15): a pool holding none of SOL, USDC or an island coin.
describe("Solana: the outside pairs, pools of two coins we do not quote", () => {
  const A = key(40);
  const B = key(41);
  const vaultsAsked = (w) => w.fetchImpl.mock.calls.filter(([, i]) => i?.body?.includes("getMultipleAccounts")).flatMap(([, i]) => JSON.parse(i.body).params[0]);

  it("values each side at its coin's market price, never doubled, on either program, and names neither coin for the $200 list", async () => {
    const w = world();
    w.jup[A] = 2;
    w.jup[B] = 0.5;
    w.jup[BAYLA] = 0.5;
    w.pool(CP, [A, 100], [B, 1_000]); // $200 + $500
    w.pool(RANGE, [A, 10], [B, 10]); // $20 + $5
    w.pool(CP, [SOL, 1], [MEME, 5]); // twice its SOL, as before: $200
    w.pool(CP, [BAYLA, 30], [MEME, 5]); // twice its BAYLA, as before: $30
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "solana")).toEqual({ chain: "solana", read: true, usd: 955, pools: 4, unvalued: 0 });
    expect(body.state).toBe("current");
    expect(body.poolCoins).toEqual([{ mint: MEME, usd: 200 }]);
  });

  it("counts a pool of one priced coin and one unpriced token at its priced side alone, and never reads the other's vault", async () => {
    const w = world();
    w.jup[A] = 2;
    const pool = w.pool(CP, [A, 100], [JUNK, 1e12]); // $200: never $400, JUNK is worth no price here
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "solana")).toEqual({ chain: "solana", read: true, usd: 200, pools: 1, unvalued: 0 });
    expect(body.state).toBe("current");
    expect(vaultsAsked(w)).toContain(pool.vault0);
    expect(vaultsAsked(w)).not.toContain(pool.vault1);
  });

  it("prices an outside coin only while Jupiter reports MARKET_DEPTH_USD or more for it; one without counts nothing and the answer stays current", async () => {
    const w = world();
    const C = key(42);
    w.jup[A] = 1;
    w.depth[A] = MARKET_DEPTH_USD - 0.01; // just under the floor: nothing
    w.jup[B] = 1;
    w.depth[B] = MARKET_DEPTH_USD; // at the floor: counted
    w.jup[C] = 1;
    w.depth[C] = undefined; // no figure at all: nothing
    w.pool(CP, [A, 300], [B, 150]); // B's side alone: $150
    w.pool(CP, [C, 300], [JUNK, 5]); // nothing priced: not a valued pool
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "solana")).toEqual({ chain: "solana", read: true, usd: 150, pools: 1, unvalued: 0 });
    expect(body.state).toBe("current");
  });

  it("counts each outside coin at most at the liquidity Jupiter reports for it, all its pools together", async () => {
    const w = world();
    w.jup[A] = 1;
    w.depth[A] = 10_000;
    w.jup[B] = 1;
    w.pool(CP, [A, 8_000], [JUNK, 1]);
    w.pool(CP, [A, 8_000], [MEME, 1]); // $16,000 of A in two pools: $10,000, A's market depth
    w.pool(CP, [B, 3_000], [JUNK, 1]); // $3,000, far under B's depth
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "solana")).toEqual({ chain: "solana", read: true, usd: 13_000, pools: 3, unvalued: 0 });
  });

  it("leaves the outside pairs out while Jupiter cannot be read, and says the answer is partial", async () => {
    const w = world();
    w.down.add("lite-api.jup.ag");
    w.jup[A] = 2;
    w.pool(CP, [SOL, 1], [MEME, 5]); // $200, whatever Jupiter says
    w.pool(CP, [A, 100], [B, 100]); // could not be valued
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "solana")).toEqual({ chain: "solana", read: true, usd: 200, pools: 1, unvalued: 1 });
    expect(body.state).toBe("partial");
    // No island coin was asked, so the list of coins with a $200 pool stands, as it did before.
    expect(body.poolCoins).toEqual([{ mint: MEME, usd: 200 }]);

    // With an island coin asked in the same read, the list goes, as it always has.
    const v = world();
    v.down.add("lite-api.jup.ag");
    v.pool(CP, [SOL, 1], [MEME, 5]);
    v.pool(CP, [BAYLA, 100], [JUNK, 5]);
    v.pool(CP, [A, 100], [B, 100]);
    const both = await readVenueTvl({ fetchImpl: v.fetchImpl, now: NOW });
    expect(chain(both, "solana")).toEqual({ chain: "solana", read: true, usd: 200, pools: 1, unvalued: 2 });
    expect(both.poolCoins).toBeUndefined();
  });

  it("asks for the island coins only when a pool is valued in one, as before, and the outside coins in the same read", async () => {
    const asks = [];
    const marketPrices = async (_chain, mints) => {
      asks.push([...mints].sort());
      return new Map(mints.map((m) => [m, { usd: 2, liquidity: 1e6 }]));
    };
    const w = world();
    w.pool(CP, [SOL, 1], [MEME, 5]);
    w.pool(CP, [A, 100], [JUNK, 5]);
    const r = await readSolana({ fetchImpl: w.fetchImpl, priceOf: async () => 100, marketPrices });
    expect(asks).toEqual([[A, JUNK].sort()]);
    expect(r).toMatchObject({ usd: 200 + 200 + 10, pools: 2, unvalued: 0 });

    asks.length = 0;
    const v = world();
    v.pool(CP, [BAYLA, 30], [MEME, 5]);
    v.pool(CP, [A, 100], [JUNK, 5]);
    await readSolana({ fetchImpl: v.fetchImpl, priceOf: async () => 100, marketPrices });
    expect(asks).toEqual([[...QUOTE_COINS.slice(2).map((c) => c.mint), A, JUNK].sort()]);
  });

  it("asks Jupiter for at most MAX_OUTSIDE_COINS outside coins, those in the most pools first; a coin past the cut counts nothing", async () => {
    const w = world();
    const coin = (i) => base58.encode(Uint8Array.from({ length: 32 }, (_, j) => (j === 0 ? 250 : j === 1 ? i : 9)));
    const HOT = coin(200);
    // JUNK beside sixty coins of one pool each, and HOT in two pools.
    const singles = Array.from({ length: 60 }, (_, i) => coin(i));
    for (const m of singles) w.pool(CP, [m, 1], [JUNK, 1]);
    w.pool(CP, [HOT, 10], [MEME, 1]);
    w.pool(CP, [HOT, 10], [coin(201), 1]);
    // JUNK (60 pools) and HOT (2) first, then the coins of one pool each by mint: the last ones are cut.
    const ones = [...singles, MEME, coin(201)].sort();
    const kept = ones.slice(0, MAX_OUTSIDE_COINS - 2);
    const cut = ones.slice(MAX_OUTSIDE_COINS - 2);
    w.jup[HOT] = 1;
    w.jup[cut[0]] = 1_000; // priced, but never asked: it adds nothing
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "solana")).toEqual({ chain: "solana", read: true, usd: 20, pools: 2, unvalued: 0 });
    const ids = w.priceCalls.filter((c) => c.url.includes("/price/v3")).flatMap((c) => new URL(c.url).searchParams.get("ids").split(","));
    expect(ids).toEqual(expect.arrayContaining([JUNK, HOT, ...kept]));
    for (const m of cut) expect(ids).not.toContain(m);
    expect(ids.filter((m) => !QUOTE_COINS.some((q) => q.mint === m))).toHaveLength(MAX_OUTSIDE_COINS);
  });
});

describe("BAYLA's liberation bar: the BAYLA in our pools against her pump.fun pool's", () => {
  /** Her pump.fun pool's BAYLA vault, as the chain answers it: owned by the pool, under Token-2022. */
  const pumpVault = (w, bayla, over = {}) =>
    w.vaults.set(PUMP_BAYLA_VAULT, { owner: TOKEN22, mint: BAYLA, authority: PUMP_BAYLA_POOL, amount: BigInt(Math.round(bayla * 1e6)), decimals: 6, ...over });

  it("is the pool the room's market strip and the island order name as hers", () => {
    expect(BUNGALOWS.find((b) => b.id === "bayla").market.pool).toBe(PUMP_BAYLA_POOL);
    expect(SOL_BASKET.find((c) => c.room === "bayla").pool).toEqual({ dex: "pumpswap", address: PUMP_BAYLA_POOL, jupiterLabel: "Pump.fun Amm" });
  });

  it("counts only our BAYLA/SOL pools, on both programs and either side's order, beside the total", async () => {
    const w = world();
    w.pool(CP, [SOL, 10], [BAYLA, 1_000]);
    w.pool(RANGE, [SOL, 1], [BAYLA, 50]);
    w.pool(CP, [BAYLA, 7], [SOL, 2]); // BAYLA as the pool's first coin
    // Her other pairings are not her SOL market (owner, 2026-11-28): none of these counts.
    w.pool(CP, [USDC, 5], [BAYLA, 200]);
    w.pool(CP, [BAYLA, 30], [MEME, 5]); // BAYLA against a coin of the venue's own
    w.pool(CP, [BAYLA, 40], [BOBO, 400]); // against another island coin
    w.pool(RANGE, [USDC, 1], [BAYLA, 60]);
    w.pool(CP, [SOL, 3], [MEME, 9]); // no BAYLA
    pumpVault(w, 4_000);
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(body.baylaFlip).toEqual({ ours: 1_057, pump: 4_000 });
    expect(chain(body, "solana")).toMatchObject({ read: true });
  });

  it("rounds each side against us, so a fraction of a coin never lifts the figure or calls the flip", async () => {
    const w = world();
    w.pool(CP, [SOL, 10], [BAYLA, 319.6]); // 31.96% of hers: the bar must say 31%, never 32%
    pumpVault(w, 999.4);
    expect((await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW })).baylaFlip).toEqual({ ours: 319, pump: 1_000 });
    __resetVenueTvl();
    const tie = world();
    tie.pool(CP, [SOL, 10], [BAYLA, 1_000.6]); // ahead by a fraction: not a whole coin more
    pumpVault(tie, 1_000.2);
    expect((await readVenueTvl({ fetchImpl: tie.fetchImpl, now: NOW })).baylaFlip).toEqual({ ours: 1_000, pump: 1_001 });
  });

  it("reads her pump.fun pool in BAYLA held, never in dollars: it needs no price and moves no total", async () => {
    const w = world();
    w.pool(CP, [SOL, 10], [BAYLA, 1_000]);
    const without = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    __resetVenueTvl();
    pumpVault(w, 1e9);
    const withIt = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(withIt.usd).toBe(without.usd);
    expect(withIt.chains).toEqual(without.chains);
    expect(withIt.baylaFlip).toEqual({ ours: 1_000, pump: 1e9 });
  });

  it("says no bar at all when the vault is not that pool's BAYLA account, and keeps Solana's row", async () => {
    for (const over of [{ authority: key(9) }, { mint: BOBO }, { owner: TOKEN }, { amount: 0n }]) {
      __resetVenueTvl();
      const w = world();
      w.pool(CP, [SOL, 10], [BAYLA, 1_000]);
      pumpVault(w, 4_000, over);
      const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
      expect(body.baylaFlip).toBeUndefined();
      expect(chain(body, "solana")).toMatchObject({ read: true, usd: 2000 });
    }
  });

  it("says no bar while our pools are not read: an outage is never an empty side", async () => {
    const w = world();
    const { vault0 } = w.pool(CP, [SOL, 10], [BAYLA, 1_000]);
    w.vaults.set(vault0, { ...w.vaults.get(vault0), mint: JUNK });
    pumpVault(w, 4_000);
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "solana")).toEqual({ chain: "solana", read: false });
    expect(body.baylaFlip).toBeUndefined();
  });

  it("reads our side as zero when the scan found no BAYLA/SOL pool, however much BAYLA sits in others", async () => {
    const w = world();
    w.pool(CP, [SOL, 3], [MEME, 9]);
    w.pool(CP, [USDC, 5], [BAYLA, 9_000]);
    pumpVault(w, 4_000);
    expect((await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW })).baylaFlip).toEqual({ ours: 0, pump: 4_000 });
  });
});

describe("Ethereum, Base and Robinhood: our factory's pairs, at twice their WETH", () => {
  it("values a pair at twice its WETH, on either side, and a pair with no WETH at nothing", async () => {
    const w = world();
    const weth = EVM_CHAINS.base.weth.toLowerCase();
    w.pairs.base = [
      pair("0x00000000000000000000000000000000000000a1", "0x00000000000000000000000000000000000000c1", weth, 10n ** 24n, 5n * 10n ** 17n), // 0.5 WETH: $2,000
      pair("0x00000000000000000000000000000000000000a2", weth, "0x00000000000000000000000000000000000000c2", 10n ** 17n, 10n ** 30n), // 0.1 WETH: $400
      pair("0x00000000000000000000000000000000000000a3", "0x00000000000000000000000000000000000000c3", "0x00000000000000000000000000000000000000c4", 10n ** 30n, 10n ** 30n),
    ];
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "base")).toEqual({ chain: "base", read: true, usd: 2400, pools: 2, unvalued: 0 });
    expect(chain(body, "robinhood")).toMatchObject({ read: true, usd: 0, pools: 0 });
  });

  // Every new pool opens on the factory that charges for it (live 2026-11-09); the total read only the first one.
  it("counts the pairs of both factories on each chain: the first one and the one that charges to open a pool", async () => {
    const w = world();
    const weth = EVM_CHAINS.ethereum.weth.toLowerCase();
    w.pairs.ethereum = [pair("0x00000000000000000000000000000000000000b1", weth, "0x00000000000000000000000000000000000000c1", 10n ** 17n, 1n)]; // $400
    w.opening.ethereum = [pair("0x00000000000000000000000000000000000000b2", "0x00000000000000000000000000000000000000c2", weth, 1n, 2n * 10n ** 17n)]; // $800
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "ethereum")).toEqual({ chain: "ethereum", read: true, usd: 1200, pools: 2, unvalued: 0 });
  });

  // Robinhood's WETH was unset, so its WETH/DODO pair added $0 however much WETH it held.
  it("values Robinhood's pairs at twice their WETH, the routers' WETH", async () => {
    const w = world();
    const weth = EVM_CHAINS.robinhood.weth.toLowerCase();
    w.pairs.robinhood = [pair("0xfa04b2bbc847a322efaa3551bfc07b18f394c067", weth, "0x384b028739f8b2c5d187bca0bbe20bd04d72f00d", 68n * 10n ** 15n, 10n ** 24n)];
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "robinhood")).toEqual({ chain: "robinhood", read: true, usd: 272, pools: 1, unvalued: 0 });
  });

  it("reads each chain's factories and WETH as the registry and the site name them", () => {
    for (const name of ["ethereum", "base", "robinhood"]) {
      const rows = REGISTRY[name];
      const at = (id) => rows.find((r) => r.id === id)?.address;
      expect(EVM_CHAINS[name].factories).toEqual([at("tegridy-factory"), at("tegridy-opening-factory")]);
    }
  });

  it("reads each chain's pairs against the WETH the site's routers use", async () => {
    const { CHAINS } = await import("../../../src/lib/chains/registry.ts");
    const wethOn = (id) => CHAINS[id].contracts.weth.toLowerCase();
    expect(EVM_CHAINS.ethereum.weth.toLowerCase()).toBe(wethOn(1));
    expect(EVM_CHAINS.base.weth.toLowerCase()).toBe(wethOn(8453));
    expect(EVM_CHAINS.robinhood.weth.toLowerCase()).toBe(wethOn(4663));
  });
});

describe("NFTs: what our Ethereum contracts hold for people, at the collection's floor", () => {
  const LOAN = NFT_HOLDERS[0].holder;
  const LIQUIDATOR = NFT_HOLDERS[1].holder;
  const VAULT = NFT_HOLDERS[2].holder;
  const { jbac, nakamigos, gnss } = NFT_COLLECTIONS;

  it("counts NFT Lending's collateral, an auction's NFTs and the JBAC vault, each at its collection's OpenSea floor in ETH", async () => {
    const w = world();
    w.nfts.set(`${jbac.address}:${LOAN}`, 2);
    w.nfts.set(`${jbac.address}:${VAULT}`, 1);
    w.nfts.set(`${nakamigos.address}:${LIQUIDATOR}`, 1);
    w.floors = { junglebay: 0.05, nakamigos: 0.2, gnssart: 9 };
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    // 3 JBAC at 0.05 + 1 Nakamigos at 0.2 = 0.35 ETH at $2,000.
    expect(body.nfts).toEqual([{ chain: "ethereum", read: true, usd: 700, nfts: 4, unvalued: 0 }]);
    expect(body).toMatchObject({ state: "current", usd: 700 });
    // Only the collections something is held in: GNSS's floor is never asked for.
    expect(w.floorCalls.map((c) => c.slug).sort()).toEqual(["junglebay", "nakamigos"]);
  });

  it("asks OpenSea nothing while no NFT is held", async () => {
    const w = world();
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(body.nfts).toEqual([{ chain: "ethereum", read: true, usd: 0, nfts: 0, unvalued: 0 }]);
    expect(w.floorCalls).toEqual([]);
  });

  it("leaves out a collection with no floor and says the total is partial", async () => {
    const w = world();
    w.nfts.set(`${gnss.address}:${LOAN}`, 1);
    w.nfts.set(`${jbac.address}:${LOAN}`, 1);
    w.floors = { junglebay: 0.05 };
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(body.nfts).toEqual([{ chain: "ethereum", read: true, usd: 100, nfts: 1, unvalued: 1 }]);
    expect(body.state).toBe("partial");
  });

  it("reads the NFTs as unread, never as zero, when OpenSea cannot be read, and keeps the rest of the total", async () => {
    const w = world();
    w.nfts.set(`${jbac.address}:${LOAN}`, 1);
    w.down.add("api.opensea.io");
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(body.nfts).toEqual([{ chain: "ethereum", read: false }]);
    expect(body.state).toBe("partial");
  });

  it("sends OpenSea's key as a header when it is set", async () => {
    process.env.OPENSEA_API_KEY = "test-key";
    try {
      const w = world();
      w.nfts.set(`${jbac.address}:${LOAN}`, 1);
      w.floors = { junglebay: 0.05 };
      await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
      expect(w.floorCalls[0].headers).toMatchObject({ "x-api-key": "test-key" });
    } finally {
      delete process.env.OPENSEA_API_KEY;
    }
  });

  it("names NFT Lending's contracts, the JBAC vault and the collections as the registry, the lending page and the marketplace do", async () => {
    const at = (id) => REGISTRY.ethereum.find((r) => r.id === id)?.address.toLowerCase();
    expect(NFT_HOLDERS.map((h) => h.holder)).toEqual([at("gondi-loan"), at("gondi-liquidator"), at("staking-jbac-vault")]);
    const { LENDING_COLLECTIONS, GONDI_LOAN_ADDRESS } = await import("../../../src/lib/gondi/loanOffer.js");
    expect(GONDI_LOAN_ADDRESS.toLowerCase()).toBe(LOAN);
    expect(Object.values(NFT_COLLECTIONS).map((c) => c.address)).toEqual(LENDING_COLLECTIONS.map((c) => c.address.toLowerCase()));
    const { VENUE_SLUG_CONTRACTS } = await import("../venue-registry.js");
    for (const c of Object.values(NFT_COLLECTIONS)) expect(VENUE_SLUG_CONTRACTS[c.slug]).toBe(c.address);
    expect(at("jbac-nft")).toBe(jbac.address);
  });
});

describe("the staking pools, as their programs and the site name them", () => {
  it("reads the ladder's staked total and coin where the ladder's own decoder does", () => {
    const d = new Uint8Array(LADDER_POOL_SIZE);
    d.set(ACCOUNT_DISCRIMINATOR.Pool, 0);
    d.set(base58.decode(BAYLA), STAKE_MINT_OFFSET);
    new DataView(d.buffer).setBigUint64(STAKE_PROGRAMS.ladder.staked, 123_456_789n, true);
    const decoded = decodeLadderPool("pool", d);
    expect(decoded.ok && decoded.value.mint).toBe(BAYLA);
    expect(decoded.ok && decoded.value.totalPrincipalRaw).toBe(123_456_789n);
    expect(STAKE_PROGRAMS.ladder.discriminator).toEqual([...ACCOUNT_DISCRIMINATOR.Pool]);
    expect(STAKE_PROGRAMS.ladder.program).toBe(REGISTRY.solana.find((r) => r.id === "bayla-ladder-program").address);
  });

  it("reads Streamflow's total_stake and coin where the SDK's own IDL puts them", () => {
    const sizes = { u8: 1, bool: 1, u64: 8, u128: 16, pubkey: 32 };
    const offset = {};
    let at = 8;
    for (const f of STAKE_POOL_IDL.types.find((t) => t.name === "StakePool").type.fields) {
      offset[f.name] = at;
      at += sizes[f.type] ?? sizes[f.type.array[0]] * f.type.array[1];
    }
    expect(offset.mint).toBe(STAKE_MINT_OFFSET);
    expect(offset.total_stake).toBe(STAKE_PROGRAMS.streamflow.staked);
    expect(STAKE_PROGRAMS.streamflow.discriminator).toEqual(STAKE_POOL_IDL.accounts.find((a) => a.name === "StakePool").discriminator);
    expect(STAKE_PROGRAMS.streamflow.program).toBe(STAKE_POOL_IDL.address);
    expect(STAKE_PROGRAMS.streamflow.program).toBe(REGISTRY.solana.find((r) => r.id === "streamflow-stake-program").address);
  });

  it("lists every Solana staking pool the site and the registry name, each with its room's coin", () => {
    const named = [
      ...BUNGALOWS.filter((b) => b.chain === "solana" && b.stakePool).map((b) => [b.stakePool, b.address]),
      ...RETIRED_STAKE_POOLS.map((r) => [r.pool, BUNGALOWS.find((b) => b.id === r.bungalow).address]),
      ...REGISTRY.solana.filter((r) => /^lighthouse-[a-z]+$/.test(r.id)).map((r) => [r.address, BUNGALOWS.find((b) => b.id === r.id.slice(11)).address]),
      [REGISTRY.solana.find((r) => r.id === "bayla-ladder-pool").address, BAYLA],
      ...Object.entries(ROOM_LADDER_POOLS).map(([id, pool]) => [pool, BUNGALOWS.find((b) => b.id === id).address]),
      [VENUE_LADDER_POOLS["call-to-arms"], BTRUMPET],
      [VENUE_LADDER_POOLS["big-brain"], BIG_BRAIN],
      ...ISLAND_READ_POOLS.filter((r) => r.chain === "solana").map((r) => [r.pool, BAYLA]),
    ];
    const listed = new Map(SOLANA_STAKE_POOLS.map((p) => [p.pool, p.mint]));
    for (const [pool, mint] of named) expect([pool, listed.get(pool)]).toEqual([pool, mint]);
    expect(listed.size).toBe(new Set(named.map(([pool]) => pool)).size);
    expect(SOLANA_STAKE_POOLS.filter((p) => p.kind === "ladder").map((p) => p.pool)).toEqual([
      REGISTRY.solana.find((r) => r.id === "bayla-ladder-pool").address,
      ...Object.keys(ROOM_LADDER_POOLS).map((id) => REGISTRY.solana.find((r) => r.id === `ladder-pool-${id}`).address),
      REGISTRY.solana.find((r) => r.id === "ladder-pool-btrumpet").address,
      REGISTRY.solana.find((r) => r.id === "ladder-pool-bigbrain").address,
    ]);
  });

  it("lists every EVM staking contract in the registry, each with its room's coin", () => {
    // A room that left the venue keeps its contracts in the registry and in the sum (island answer 37, 2026-11-15).
    const LEFT = { qr: "0x2b5050f01d64fbb3e4ac44dc07f0732bfb5ecadf" };
    const coinOf = (id) => {
      const room = id.replace(/^(ladder|lighthouse)-/, "").replace(/-retired$/, "");
      if (LEFT[room]) return LEFT[room];
      return (/^(tegridy-staking|legacy-staking-v\d)$/.test(id) ? BUNGALOWS.find((b) => b.id === "toweli") : BUNGALOWS.find((b) => b.id === room)).address.toLowerCase();
    };
    for (const name of ["ethereum", "base", "robinhood"]) {
      const rows = REGISTRY[name].filter((r) => /^(tegridy-staking|legacy-staking-v\d|(ladder|lighthouse)-[a-z]+(-retired)?)$/.test(r.id));
      const listed = (EVM_STAKE_POOLS[name] ?? []).map((p) => [p.address, p.token]);
      expect(listed.sort()).toEqual(rows.map((r) => [r.address.toLowerCase(), coinOf(r.id)]).sort());
    }
    for (const b of BUNGALOWS.filter((r) => (r.chain === "ethereum" || r.chain === "base") && r.stakePool)) {
      expect(EVM_STAKE_POOLS[b.chain].find((p) => p.address === b.stakePool.toLowerCase())?.token).toBe(b.address.toLowerCase());
    }
    expect(STAKE_CHAINS).toEqual(["solana", "ethereum", "base"]);
  });

  it("asks each EVM contract its own count of what is staked: TegridyStaking's totalStaked(), a ladder's or lighthouse's totalSupply()", () => {
    const toweli = BUNGALOWS.find((b) => b.id === "toweli").address.toLowerCase();
    for (const p of Object.values(EVM_STAKE_POOLS).flat()) {
      expect([p.address, p.staked]).toEqual([p.address, toFunctionSelector(p.token === toweli ? "totalStaked()" : "totalSupply()")]);
    }
  });
});

describe("staking: each pool's own count of what is staked, at the market's price", () => {
  it("counts Solana's ladder and lighthouse at Jupiter's price, never at our pools' BAYLA price, and adds them to the total", async () => {
    const w = world();
    w.pool(CP, [SOL, 10], [BAYLA, 1_000]); // $2,000, and BAYLA = $1 in our pools
    const [ladder, lighthouse] = SOLANA_STAKE_POOLS;
    w.stake(ladder.pool, 3_000_000_000n); // 3,000 BAYLA
    w.stake(lighthouse.pool, 1_000_000_000n); // 1,000 BAYLA
    w.jup[BAYLA] = 0.25;
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(staked(body, "solana")).toEqual({ chain: "solana", read: true, usd: 1000, vaults: 2, unvalued: 0 });
    expect(body).toMatchObject({ state: "current", usd: 3000 });
    expect(body.staking.map((s) => s.chain)).toEqual(["solana", "ethereum", "base"]);
  });

  it("counts the EVM contracts at DefiLlama's price, asking only for the coins something is staked in", async () => {
    const w = world();
    const toweli = EVM_STAKE_POOLS.ethereum[0];
    const qr = EVM_STAKE_POOLS.base[0];
    w.evmStakes[toweli.address] = 1_000_000n * 10n ** 18n;
    w.evmStakes[qr.address] = 2_000n * 10n ** 18n;
    w.llama[`ethereum:${toweli.token}`] = 0.0001;
    w.llama[`base:${qr.token}`] = 0.5;
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(staked(body, "ethereum")).toEqual({ chain: "ethereum", read: true, usd: 100, vaults: 1, unvalued: 0 });
    expect(staked(body, "base")).toEqual({ chain: "base", read: true, usd: 1000, vaults: 1, unvalued: 0 });
    expect(body).toMatchObject({ state: "current", usd: 1100 });
    expect(w.priceCalls.map((c) => c.url).sort()).toEqual([
      `https://coins.llama.fi/prices/current/base:${qr.token}`,
      `https://coins.llama.fi/prices/current/ethereum:${toweli.token}`,
    ]);
  });

  it("asks for no price at all while nothing is staked", async () => {
    const w = world();
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(body.staking).toEqual(STAKE_CHAINS.map((c) => ({ chain: c, read: true, usd: 0, vaults: 0, unvalued: 0 })));
    expect(body.state).toBe("current");
    expect(w.priceCalls).toEqual([]);
  });

  it("leaves out a staked coin the market has no price for, and says so", async () => {
    const w = world();
    const bobo = SOLANA_STAKE_POOLS.find((p) => p.mint.startsWith("4nV5"));
    w.stake(bobo.pool, 5_000_000n);
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(staked(body, "solana")).toEqual({ chain: "solana", read: true, usd: 0, vaults: 0, unvalued: 1 });
    expect(body.state).toBe("partial");
  });

  it("reads a pool that is not its program's pool of its coin as unread, never as a number, and keeps the pools", async () => {
    const w = world();
    w.pool(CP, [SOL, 2], [MEME, 1]);
    const [ladder, lighthouse] = SOLANA_STAKE_POOLS;
    w.stakes.get(ladder.pool).owner = STAKE_PROGRAMS.streamflow.program;
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(staked(body, "solana")).toEqual({ chain: "solana", read: false });
    expect(chain(body, "solana")).toMatchObject({ read: true, usd: 400 });
    expect(body).toMatchObject({ state: "partial", usd: 400 });
    w.stakes.get(ladder.pool).owner = STAKE_PROGRAMS.ladder.program;
    Buffer.from(base58.decode(MEME)).copy(w.stakes.get(lighthouse.pool).data, STAKE_MINT_OFFSET);
    __resetVenueTvl();
    expect(staked(await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW }), "solana")).toEqual({ chain: "solana", read: false });
  });

  it("reads a chain's staking as unread when the market price cannot be read", async () => {
    const w = world();
    w.stake(SOLANA_STAKE_POOLS[0].pool, 1_000_000n);
    w.down.add("lite-api.jup.ag");
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(staked(body, "solana")).toEqual({ chain: "solana", read: false });
    expect(body.state).toBe("partial");
  });

  it("asks Jupiter for at most 50 coins at a time, and puts the answers together", async () => {
    const w = world();
    const coins = Array.from({ length: 120 }, (_, i) => key(100 + i));
    for (const c of coins) w.jup[c] = 2;
    const got = await readMarketPrices("solana", coins, w.fetchImpl);
    expect(w.priceCalls.map((c) => new URL(c.url).searchParams.get("ids").split(",").length)).toEqual([50, 50, 20]);
    expect([...got.keys()].sort()).toEqual([...coins].sort());
    // Each with the liquidity Jupiter reports beside its price.
    expect([...got.values()]).toEqual(coins.map(() => ({ usd: 2, liquidity: 1e6 })));
  });

  it("asks Jupiter's keyed host when its key is set, and the keyless one when that refuses", async () => {
    vi.stubEnv("JUPITER_API_KEY", "server-key");
    const w = world();
    w.stake(SOLANA_STAKE_POOLS[0].pool, 2_000_000n); // 2 BAYLA
    w.jup[BAYLA] = 3;
    w.down.add("api.jup.ag");
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(staked(body, "solana")).toMatchObject({ read: true, usd: 6 });
    expect(w.priceCalls.map((c) => [new URL(c.url).host, c.headers["x-api-key"]])).toEqual([
      ["api.jup.ag", "server-key"],
      ["lite-api.jup.ag", undefined],
    ]);
    vi.unstubAllEnvs();
  });
});

describe("the total: every chain, or it says which it is missing", () => {
  it("sums the chains and is current when every chain was read", async () => {
    const w = world();
    w.pool(CP, [SOL, 2], [MEME, 1]);
    w.pairs.ethereum = [pair("0x00000000000000000000000000000000000000e1", "0x00000000000000000000000000000000000000f1", EVM_CHAINS.ethereum.weth.toLowerCase(), 1n, 10n ** 17n)];
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(body).toMatchObject({ state: "current", usd: 800, readAt: new Date(NOW).toISOString() });
    expect(body.chains.map((c) => c.chain)).toEqual(["solana", "ethereum", "base", "robinhood", "hyperevm"]);
    // Our HyperEVM factory, read: no pool opened yet.
    expect(chain(body, "hyperevm")).toEqual({ chain: "hyperevm", read: true, usd: 0, pools: 0, unvalued: 0 });
  });

  it("is partial when HyperEVM cannot be read: it is named, with no number", async () => {
    const w = world();
    w.pool(CP, [SOL, 2], [MEME, 1]);
    w.down.add("hyperevm");
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(body).toMatchObject({ state: "partial", usd: 400 });
    expect(chain(body, "hyperevm")).toEqual({ chain: "hyperevm", read: false });
  });

  it("is partial when a chain cannot be read: that chain is named, with no number", async () => {
    const w = world();
    w.pool(CP, [SOL, 2], [MEME, 1]);
    w.down.add("base");
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(body).toMatchObject({ state: "partial", usd: 400 });
    expect(chain(body, "base")).toEqual({ chain: "base", read: false });
  });

  it("is unread, with no number at all, when no chain could be read", async () => {
    const w = world();
    for (const c of ["solana", "ethereum", "base", "robinhood", "hyperevm"]) w.down.add(c);
    expect(await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW })).toEqual({ state: "unread" });
  });

  it("reads Solana as unread, not zero, when the SOL price cannot be read", async () => {
    const w = world();
    w.pool(CP, [SOL, 2], [MEME, 1]);
    w.sol = 0;
    const body = await readVenueTvl({ fetchImpl: w.fetchImpl, now: NOW });
    expect(chain(body, "solana")).toEqual({ chain: "solana", read: false });
  });
});

function makeReq(origin = "https://tegridyfarms.vercel.app") {
  return { method: "GET", query: { resource: "venue-tvl" }, headers: { origin } };
}
function makeRes() {
  const headers = {};
  const out = { status: 0, body: undefined, headers };
  const res = {
    setHeader: (k, v) => ((headers[k] = v), res),
    status: (c) => ((out.status = c), res),
    json: (b) => ((out.body = b), res),
    end: () => res,
  };
  return { res, out };
}

describe("handleVenueTvl", () => {
  it("serves a whole answer with a minute's edge cache, and reads the chains once a minute", async () => {
    const w = world();
    w.pool(CP, [SOL, 2], [MEME, 1]);
    const first = makeRes();
    await handleVenueTvl(makeReq(), first.res, { fetchImpl: w.fetchImpl, nowMs: NOW });
    expect(first.out.status).toBe(200);
    expect(first.out.body).toMatchObject({ state: "current", usd: 400 });
    expect(first.out.headers["Cache-Control"]).toMatch(/s-maxage=60/);
    const reads = w.calls.length;
    const again = makeRes();
    await handleVenueTvl(makeReq(), again.res, { fetchImpl: w.fetchImpl, nowMs: NOW + 59_000 });
    expect(again.out.body).toEqual(first.out.body);
    expect(w.calls.length).toBe(reads);
    await handleVenueTvl(makeReq(), makeRes().res, { fetchImpl: w.fetchImpl, nowMs: NOW + 61_000 });
    expect(w.calls.length).toBeGreaterThan(reads);
  });

  it("caches a partial answer for 15 seconds only, and an unread one is a 502 with no number", async () => {
    const w = world();
    w.down.add("base");
    const partial = makeRes();
    await handleVenueTvl(makeReq(), partial.res, { fetchImpl: w.fetchImpl, nowMs: NOW });
    expect(partial.out.body.state).toBe("partial");
    expect(partial.out.headers["Cache-Control"]).toMatch(/s-maxage=15$/);
    __resetVenueTvl();
    for (const c of ["solana", "ethereum", "robinhood", "hyperevm"]) w.down.add(c);
    const unread = makeRes();
    await handleVenueTvl(makeReq(), unread.res, { fetchImpl: w.fetchImpl, nowMs: NOW });
    expect(unread.out.status).toBe(502);
    expect(unread.out.body).toEqual({ state: "unread" });
  });

  it("refuses another site's page in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const w = world();
    const { res, out } = makeRes();
    await handleVenueTvl(makeReq("https://evil.example"), res, { fetchImpl: w.fetchImpl, nowMs: NOW });
    expect(out.status).toBe(403);
    expect(w.fetchImpl).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });
});
