// @vitest-environment node
//
// NODE, not the project's jsdom default: the counter reads the house wallet list as a file
// (readHouseWallets), and under jsdom a script's import.meta.url is not a file: URL.
//
// venue-volume.mjs and its chain readers: what .github/workflows/venue-volume.yml runs hourly.
// The classifiers are checked against real mainnet transactions (fixtures/venue-volume,
// recorded 2026-10-19) and the figures of that day's hand read; the cursor and write
// rules against fakes. Each `it` names the broken reader it would catch.
import { describe, it, expect, vi } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  EVM_CHAINS,
  ISLAND_COINS,
  JUPITER_FEE_ACCOUNTS,
  LOAN_EMITTED_TOPIC,
  NFT_LENDING,
  PRICE_IDS_MAX,
  listPairs,
  loanEmitted,
  readNftLoans,
  SOLANA_BOTS,
  SOL_MINT,
  USDC_MINT,
  VENUE_PROGRAM,
  blockscoutLogs,
  evmRpc,
  decodePool,
  evmSwapLeg,
  hyperEvmCounted,
  isPoolAccount,
  jupiterSwap,
  keptMarks,
  MARKS_PER_RUN,
  poolSwap,
  readEvmChain,
  readJupiter,
  readSolanaPools,
  base58,
  unbase58,
} from "./lib/venue-volume-chain.mjs";
import { DB_TIMEOUT_MS, READERS, RUN_BUDGET_MS, addUp, islandPrices, legUsd, main, postgrest, readHouseWallets, readOrderBookFills, spotPrice } from "./venue-volume.mjs";
import { backfillPool, main as backfillMain } from "./venue-pool-swaps-backfill.mjs";
import { VOLUME_SOURCES, summarize, volumeSources } from "../api/_lib/venueVolumePolicy.js";

const HERE = dirname(fileURLToPath(import.meta.url));
// The pool transactions' instructions were read again on 2026-12-04, for the pool reader.
const FX =JSON.parse(readFileSync(join(HERE, "fixtures", "venue-volume", "mainnet.json"), "utf-8"));
// Test runs of V2 builds (2026-10-23), shaped as transactions: no V2 swap of ours was on chain yet.
const V2 = JSON.parse(readFileSync(join(HERE, "fixtures", "venue-volume", "v2-simulation.json"), "utf-8"));
// Read 2026-11-10: a price keeper trip, and two swaps whose fee was paid in USDT.
const NOV = JSON.parse(readFileSync(join(HERE, "fixtures", "venue-volume", "mainnet-2026-11.json"), "utf-8"));
const [WSOL_FEE, USDC_FEE] = JUPITER_FEE_ACCOUNTS;
const USDT_FEE = "GT8LWC8xwwXGE9FatRyMDZccSYBqYNRMZkz2SCdgV6dj";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const KEEPER = "9WAugU3g3YECwuEuoPy3NEH5Co475fHATGdjr2dy2Fcz";
// Each chain's factory that charges to open a pool: none of them had a pair when these were recorded.
const OPENING = new Set(Object.values(EVM_CHAINS).map((c) => c.factories[1].toLowerCase()));
const ETH_FACTORY = EVM_CHAINS.ethereum.factories[0].toLowerCase();
const TOWELI = "0x420698cfdeddea6bc78d59bc17798113ad278f9d";
// Read 2026-11-13: the first loan on NFT Lending, as its LoanEmitted log.
const LOANS = JSON.parse(readFileSync(join(HERE, "fixtures", "venue-volume", "gondi-loan-2026-11.json"), "utf-8"));
const BAYLA = "7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump";
const SOL_BAYLA = decodePool("ErvzV1NMZmcfAqZtGH4AQhYAjn77nJEworKK1mYPz5w4", FX.pool_solBayla);
const BAYLA_USDC = decodePool("J35mQ6UF9PpB6bQMes2TRVUMbJVPwMYjcfapbkdm8mYm", FX.pool_baylaUsdc);

// A transaction shaped as getTransaction (jsonParsed) returns it, built from its instructions.
// `call` is a program's instruction by its Anchor name, with the instructions it calls; `move`
// is a token transfer. Every token account starts at 10^15 and the balances are what the
// transfers leave, so a reader of balances and a reader of instructions see the same chain.
const anchorTag = (name) => createHash("sha256").update(name).digest().subarray(0, 8);
const call = (programId, name, inner = []) => ({ programId, data: base58(Buffer.concat([anchorTag(`global:${name}`), Buffer.alloc(16, 1)])), inner });
const move = (source, destination, amount) => ({
  programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  parsed: { type: "transferChecked", info: { source, destination, tokenAmount: { amount: String(amount) } } },
});
function txOf(payer, top) {
  const strip = ({ inner: _inner, ...ix }, stackHeight) => ({ ...ix, stackHeight });
  const flat = (list, height) => list.flatMap((ix) => [strip(ix, height), ...flat(ix.inner ?? [], height + 1)]);
  const instructions = top.map((ix) => strip(ix, 1));
  const innerInstructions = top.map((ix, index) => ({ index, instructions: flat(ix.inner ?? [], 2) })).filter((g) => g.instructions.length);
  const moves = [...instructions, ...innerInstructions.flatMap((g) => g.instructions)].filter((ix) => ix.parsed).map((ix) => ix.parsed.info);
  const keys = [payer, ...new Set(moves.flatMap((m) => [m.source, m.destination]))];
  const pre = keys.slice(1).map(() => 10n ** 15n);
  const post = [...pre];
  for (const m of moves) {
    post[keys.indexOf(m.source) - 1] -= BigInt(m.tokenAmount.amount);
    post[keys.indexOf(m.destination) - 1] += BigInt(m.tokenAmount.amount);
  }
  const balances = (list) => list.map((n, i) => ({ accountIndex: i + 1, uiTokenAmount: { amount: String(n) } }));
  return {
    meta: { err: null, preTokenBalances: balances(pre), postTokenBalances: balances(post), innerInstructions },
    transaction: { signatures: ["built"], message: { accountKeys: keys, instructions } },
  };
}

describe("our pools: a swap is one vault in and the other out, by the pool program's own swap calls", () => {
  it("reads the pool layout (vaults at 72/104, mints at 168/200, decimals at 331/332)", () => {
    expect(SOL_BAYLA.mint0).toBe(SOL_MINT);
    expect(SOL_BAYLA.mint1).toBe(BAYLA);
    expect([SOL_BAYLA.decimals0, SOL_BAYLA.decimals1]).toEqual([9, 6]);
    expect(BAYLA_USDC.mint1).toBe(USDC_MINT);
  });

  it("values a SOL-in swap on its SOL leg (0.01 SOL in, 2026-10-08)", () => {
    const hit = poolSwap(FX.poolSolIn, SOL_BAYLA);
    expect(hit.leg).toEqual({ mint: SOL_MINT, raw: 10_000_000n });
    expect(hit.payer).toBe("Upmhw8i6RSLXoj4yGzq9ZYLXb4UzZMRm7BSX8BxCdEd");
  });

  it("values a BAYLA-in swap on the SOL it took out (0.12536479 SOL, 2026-10-18)", () => {
    const hit = poolSwap(FX.poolBaylaIn, SOL_BAYLA);
    expect(hit.leg).toEqual({ mint: SOL_MINT, raw: 125_364_790n });
    expect(hit.payer).toBe("CzacL7gUCr4HYz6a2TGJjnmAR3Uxc65WEkKy6rU8w5bf");
  });

  it("values a USDC pool's swap on USDC (20 USDC in, 2026-10-16)", () => {
    expect(poolSwap(FX.poolUsdcIn, BAYLA_USDC).leg).toEqual({ mint: USDC_MINT, raw: 20_000_000n });
  });

  it("does not count a deposit, or another pool's transaction", () => {
    expect(poolSwap(FX.poolDeposit, SOL_BAYLA)).toBeNull();
    expect(poolSwap(FX.poolUsdcIn, SOL_BAYLA)).toBeNull();
  });

  // About $2.5k of the $34k shown on 2026-11-10 was the keeper's, counted as anyone's.
  it("counts the venue's own price keeper as a bot (its 0.055848246 SOL trip, 2026-11-09)", async () => {
    const pool = decodePool("3YRW6wJscukRaWutB6QgPwtK1EQM9KA7CXcXTtmN3GJK", NOV.pool_keeperCoin);
    const hit = poolSwap(NOV.keeperTrip, pool);
    expect(hit).toEqual({ leg: { mint: SOL_MINT, raw: 55_848_246n }, payer: KEEPER });
    const t = await addUp(null, [hit], async () => 100, SOLANA_BOTS);
    expect(t).toEqual({ swaps: 1, usd: 5.584825, unpriced: 0, bot_swaps: 1, bot_usd: 5.584825 });
  });
});

describe("our pools: only the pool program's own swap calls count", () => {
  const { vault0: SOL_VAULT, vault1: BAYLA_VAULT } = SOL_BAYLA;
  const [TRADER, EMPTY] = ["Trader1111111111111111111111111111111111111", "Empty11111111111111111111111111111111111111"];
  const ROUTER = "Router1111111111111111111111111111111111111";
  const swapIn = (name = "swap_base_input") =>
    call(VENUE_PROGRAM, name, [move("traderSol", SOL_VAULT, 500_000_000), move(BAYLA_VAULT, "traderBayla", 4_000_000_000)]);
  const withdraw = () => call(VENUE_PROGRAM, "withdraw", [move(SOL_VAULT, "traderSol", 1_500_000_000), move(BAYLA_VAULT, "traderBayla", 12_000_000_000)]);
  const sweep = () => call(VENUE_PROGRAM, "sweep_fees", [move(SOL_VAULT, "ownerSol", 20_000_000), move(BAYLA_VAULT, "ownerBayla", 70_000_000)]);
  const transfer = () => move("traderSol", SOL_VAULT, 2_000_000_000);

  it("reads the real pools' tag and the two swap calls' tags as the program names them", () => {
    expect(Buffer.from(FX.pool_solBayla, "base64").subarray(0, 8)).toEqual(anchorTag("account:PoolState"));
    expect(Buffer.from(NOV.pool_keeperCoin, "base64").subarray(0, 8)).toEqual(anchorTag("account:PoolState"));
    const tags = [FX.poolSolIn, FX.poolBaylaIn, FX.poolUsdcIn, NOV.keeperTrip].map((tx) =>
      tx.transaction.message.instructions.filter((ix) => ix.programId === VENUE_PROGRAM).map((ix) => unbase58(ix.data).subarray(0, 8).toString("hex")),
    );
    expect(tags).toEqual([1, 2, 3, 4].map(() => [anchorTag("global:swap_base_input").toString("hex")]));
  });

  it("counts a swap at its own amounts, on either swap call", () => {
    const want = { leg: { mint: SOL_MINT, raw: 500_000_000n }, payer: TRADER };
    expect(poolSwap(txOf(TRADER, [swapIn()]), SOL_BAYLA)).toEqual(want);
    expect(poolSwap(txOf(TRADER, [swapIn("swap_base_output")]), SOL_BAYLA)).toEqual(want);
    // Some nodes give a top-level instruction no stack height: it is 1.
    const unnumbered = txOf(TRADER, [swapIn()]);
    delete unnumbered.transaction.message.instructions[0].stackHeight;
    expect(poolSwap(unnumbered, SOL_BAYLA)).toEqual(want);
  });

  const NOT_SWAPS = {
    "a deposit": [call(VENUE_PROGRAM, "deposit", [transfer(), move("traderBayla", BAYLA_VAULT, 16_000_000_000)])],
    "a withdrawal": [withdraw()],
    "a fee sweep": [sweep()],
    "a plain transfer and a withdrawal": [transfer(), withdraw()],
    "a plain transfer and a fee sweep": [transfer(), sweep()],
  };
  it.each(Object.keys(NOT_SWAPS))("counts no swap for %s: the pool program made no swap call", (name) => {
    expect(poolSwap(txOf(TRADER, NOT_SWAPS[name]), SOL_BAYLA)).toBeNull();
  });

  it("counts a swap at its own amounts when a fee sweep moves the same vaults in that transaction", () => {
    const tx = txOf(TRADER, [swapIn(), sweep()]);
    expect(poolSwap(tx, SOL_BAYLA)).toEqual({ leg: { mint: SOL_MINT, raw: 500_000_000n }, payer: TRADER });
  });

  it("counts only calls to the pool program itself, never another program's call of the same name", () => {
    const named = txOf(TRADER, [call(ROUTER, "swap_base_input", [transfer(), move(BAYLA_VAULT, "traderBayla", 16_000_000_000)])]);
    expect(poolSwap(named, SOL_BAYLA)).toBeNull();
    const around = txOf(TRADER, [call(ROUTER, "swap_base_input", [transfer(), swapIn()])]);
    expect(poolSwap(around, SOL_BAYLA)).toEqual({ leg: { mint: SOL_MINT, raw: 500_000_000n }, payer: TRADER });
  });

  it("counts each swap call for its own pool only, with two of our pools in one transaction", () => {
    const COIN_POOL = decodePool("3YRW6wJscukRaWutB6QgPwtK1EQM9KA7CXcXTtmN3GJK", NOV.pool_keeperCoin);
    expect(COIN_POOL.mint0).toBe(SOL_MINT);
    const first = call(VENUE_PROGRAM, "swap_base_input", [move("traderBayla", BAYLA_VAULT, 8_000_000_000), move(SOL_VAULT, COIN_POOL.vault0, 1_000_000_000)]);
    const solIn = call(VENUE_PROGRAM, "swap_base_input", [move("traderSol", COIN_POOL.vault0, 300_000_000), move(COIN_POOL.vault1, "traderCoin", 5_000_000_000)]);
    const solOut = call(VENUE_PROGRAM, "swap_base_output", [move("traderCoin", COIN_POOL.vault1, 5_000_000_000), move(COIN_POOL.vault0, "traderSol", 300_000_000)]);
    for (const second of [solIn, solOut]) {
      const tx = txOf(TRADER, [first, second]);
      expect(poolSwap(tx, SOL_BAYLA)).toEqual({ leg: { mint: SOL_MINT, raw: 1_000_000_000n }, payer: TRADER });
      expect(poolSwap(tx, COIN_POOL)).toEqual({ leg: { mint: SOL_MINT, raw: 300_000_000n }, payer: TRADER });
    }
  });

  it("counts a swap call made inside another program's call, on that call's own transfers", () => {
    const tx = txOf(TRADER, [call(ROUTER, "route", [swapIn("swap_base_output")])]);
    expect(tx.meta.innerInstructions[0].instructions.map((ix) => ix.stackHeight)).toEqual([2, 3, 3]);
    expect(poolSwap(tx, SOL_BAYLA)).toEqual({ leg: { mint: SOL_MINT, raw: 500_000_000n }, payer: TRADER });
  });

  it("counts only the transfers a swap call makes itself, not those of a call beneath it", () => {
    const deeper = call(ROUTER, "hook", [transfer()]);
    const tx = txOf(TRADER, [call(VENUE_PROGRAM, "swap_base_input", [move("traderSol", SOL_VAULT, 500_000_000), deeper, move(BAYLA_VAULT, "traderBayla", 4_000_000_000)])]);
    expect(poolSwap(tx, SOL_BAYLA)).toEqual({ leg: { mint: SOL_MINT, raw: 500_000_000n }, payer: TRADER });
  });

  it("ends a swap call's transfers at the next call beside it", () => {
    const tx = txOf(TRADER, [call(ROUTER, "route", [swapIn(), call(ROUTER, "next", [transfer()])])]);
    expect(tx.meta.innerInstructions[0].instructions.map((ix) => ix.stackHeight)).toEqual([2, 3, 3, 2, 3]);
    expect(poolSwap(tx, SOL_BAYLA)).toEqual({ leg: { mint: SOL_MINT, raw: 500_000_000n }, payer: TRADER });
  });

  it("counts only the token programs' transfers", () => {
    const tx = txOf(TRADER, [call(VENUE_PROGRAM, "swap_base_input", [move("traderSol", SOL_VAULT, 500_000_000), move(BAYLA_VAULT, "traderBayla", 4_000_000_000), transfer()])]);
    tx.meta.innerInstructions[0].instructions[2].programId = ROUTER;
    expect(poolSwap(tx, SOL_BAYLA)).toEqual({ leg: { mint: SOL_MINT, raw: 500_000_000n }, payer: TRADER });
  });

  it("refuses an inner instruction with no stack height instead of guessing whose it is", () => {
    const tx = txOf(TRADER, [swapIn()]);
    delete tx.meta.innerInstructions[0].instructions[1].stackHeight;
    expect(() => poolSwap(tx, SOL_BAYLA)).toThrow(/no stack height: built/);
  });

  // The program moves both coins in every swap, each with one transferChecked. An answer that
  // shows a swap call with any other count was not read in full: reading it as "no swap" would
  // move the cursor past that swap for good.
  it("refuses a swap call whose two transfers the answer does not show, instead of reading it as no swap", () => {
    for (const inner of [null, undefined, []]) {
      const bare = txOf(TRADER, [swapIn()]);
      bare.meta.innerInstructions = inner;
      expect(() => poolSwap(bare, SOL_BAYLA)).toThrow(/without its two transfers: built/);
    }
    const unparsed = txOf(TRADER, [swapIn()]);
    const payOut = unparsed.meta.innerInstructions[0].instructions[1];
    delete payOut.parsed;
    payOut.data = base58(Buffer.alloc(9, 12));
    expect(() => poolSwap(unparsed, SOL_BAYLA)).toThrow(/without its two transfers: built/);
    const nested = txOf(TRADER, [call(ROUTER, "route", [call(VENUE_PROGRAM, "swap_base_input", [move("traderSol", SOL_VAULT, 500_000_000)])])]);
    expect(() => poolSwap(nested, SOL_BAYLA)).toThrow(/without its two transfers: built/);
    const three = txOf(TRADER, [call(VENUE_PROGRAM, "swap_base_input", [move("traderSol", SOL_VAULT, 500_000_000), move(BAYLA_VAULT, "traderBayla", 4_000_000_000), transfer()])]);
    expect(() => poolSwap(three, SOL_BAYLA)).toThrow(/without its two transfers: built/);
  });

  it("knows a pool account by its tag as well as its size", () => {
    expect(isPoolAccount(FX.pool_solBayla)).toBe(true);
    expect(isPoolAccount(Buffer.alloc(637).toString("base64"))).toBe(false);
    expect(isPoolAccount(Buffer.from(FX.pool_solBayla, "base64").subarray(0, 600).toString("base64"))).toBe(false);
    expect(() => decodePool(EMPTY, Buffer.alloc(637).toString("base64"))).toThrow(/no pool tag/);
  });
});

describe("Jupiter: the swap's own SOL or USDC leg, from Jupiter's events", () => {
  it("fee taken from a SOL input: the full input, 0.07 SOL (fee added back)", () => {
    expect(jupiterSwap(FX.jupSolInFeeIn, WSOL_FEE).leg).toEqual({ mint: SOL_MINT, raw: 70_000_000n });
  });

  it("fee taken from a USDC input: the full input, 6.167447 USDC", () => {
    expect(jupiterSwap(FX.jupUsdcToSolFeeIn, USDC_FEE).leg).toEqual({ mint: USDC_MINT, raw: 6_167_447n });
  });

  it("fee taken from the SOL output: the SOL out before the fee", () => {
    expect(jupiterSwap(FX.jupBaylaToSolFeeOut, WSOL_FEE).leg).toEqual({ mint: SOL_MINT, raw: 322_277_263n });
  });

  it("SOL to USDC values on USDC, the dollars themselves", () => {
    expect(jupiterSwap(FX.jupSolToUsdcFeeOut, USDC_FEE).leg).toEqual({ mint: USDC_MINT, raw: 26_298_941n });
  });

  it("counts a swap only under the fee account its fee went to", () => {
    expect(jupiterSwap(FX.jupSolInFeeIn, USDC_FEE)).toBeNull();
  });

  it("leaves a Jupiter route through our own pool to the pool reader, so it counts once", () => {
    const viaOurPool = structuredClone(FX.jupSolInFeeIn);
    viaOurPool.transaction.message.accountKeys.push(VENUE_PROGRAM);
    expect(jupiterSwap(viaOurPool, WSOL_FEE)).toBeNull();
  });

  it("does not count a pool-opening fee (no Jupiter, our program)", () => {
    expect(FX.poolOpeningFee.transaction.message.accountKeys).toContain(VENUE_PROGRAM);
    expect(jupiterSwap(FX.poolOpeningFee, WSOL_FEE)).toBeNull();
  });

  it("refuses a fee with no SwapEvent instead of counting it as nothing", () => {
    const stripped = structuredClone(FX.jupSolInFeeIn);
    for (const g of stripped.meta.innerInstructions) {
      g.instructions = g.instructions.filter((ix) => !ix.data || jupiterKind(ix.data) !== "swap");
    }
    expect(() => jupiterSwap(stripped, WSOL_FEE)).toThrow(/no SwapEvent/);
  });
});

describe("Jupiter V2 builds: one SwapsEvent, no FeeEvent, the fee read from the fee account", () => {
  it("SOL to BAYLA, fee taken from the SOL input: the full 0.097 SOL", () => {
    expect(jupiterSwap(V2.v2SolToBaylaFeeIn, WSOL_FEE).leg).toEqual({ mint: SOL_MINT, raw: 97_000_000n });
  });

  it("USDC to BAYLA through SOL, two hops, fee taken from the USDC input: the full 10 USDC", () => {
    expect(jupiterSwap(V2.v2UsdcToBaylaFeeIn, USDC_FEE).leg).toEqual({ mint: USDC_MINT, raw: 10_000_000n });
  });

  it("BAYLA to SOL, fee taken from the SOL output: the SOL out before the fee", () => {
    expect(jupiterSwap(V2.v2BaylaToSolFeeOut, WSOL_FEE).leg).toEqual({ mint: SOL_MINT, raw: 368_788_466n });
  });

  it("counts a V2 swap only under the fee account that grew", () => {
    expect(jupiterSwap(V2.v2SolToBaylaFeeIn, USDC_FEE)).toBeNull();
  });

  it("refuses a SwapsEvent cut short instead of counting fewer hops", () => {
    const cut = structuredClone(V2.v2UsdcToBaylaFeeIn);
    for (const g of cut.meta.innerInstructions) {
      for (const ix of g.instructions) {
        if (typeof ix.data !== "string" || ix.programId !== "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4") continue;
        const d = unbase58(ix.data);
        if (d.subarray(8, 16).toString("hex") === "982f4eebc0606e6a") ix.data = base58(d.subarray(0, d.length - 1));
      }
    }
    expect(() => jupiterSwap(cut, USDC_FEE)).toThrow(/shorter than its 2 hops/);
  });
});

// The site takes its fee in USDT since 2026-11-02 (#1105); the counter read only the WSOL and
// USDC accounts, so 9 swaps (about $625) by 2026-11-10 were never counted.
describe("Jupiter, fee paid in USDT: the vault's USDT account, USDT valued as dollars", () => {
  it("reads the vault's USDT fee account", () => {
    expect(JUPITER_FEE_ACCOUNTS).toContain(USDT_FEE);
  });

  it("fee taken from a USDT input: the full 20 USDT (2026-11-02)", () => {
    expect(jupiterSwap(NOV.jupUsdtInFeeIn, USDT_FEE).leg).toEqual({ mint: USDT, raw: 20_000_000n });
  });

  it("fee taken from the USDT output: the USDT out before the fee, 22.014648 (2026-11-08)", () => {
    expect(jupiterSwap(NOV.jupUsdtOutFeeOut, USDT_FEE).leg).toEqual({ mint: USDT, raw: 22_014_648n });
  });

  it("values USDT as dollars, like USDC", () => {
    expect(legUsd({ mint: USDT, raw: 1_000_000n }, {})).toBe(1);
  });

  it("reads a fee account the cursor has never seen from its first signature, the others from their cursor", async () => {
    const lists = {
      [WSOL_FEE]: ["w1"],
      [USDC_FEE]: ["c1"],
      [USDT_FEE]: ["u0", "u1", "u2"],
    };
    // u0 stands for the account's creation (2026-11-02): no swap, no fee.
    const created = { meta: { err: null, innerInstructions: [], preTokenBalances: [], postTokenBalances: [] }, transaction: { signatures: ["u0"], message: { accountKeys: [KEEPER, USDT_FEE] } } };
    const txs = { u0: created, u1: NOV.jupUsdtInFeeIn, u2: NOV.jupUsdtOutFeeOut };
    const asked = {};
    const call = async (method, params) => {
      if (method === "getSignaturesForAddress") {
        const [address, { until }] = params;
        asked[address] = until ?? null;
        const newestFirst = [...lists[address]].reverse().map((signature) => ({ signature, err: null }));
        const cut = until ? newestFirst.findIndex((s) => s.signature === until) : -1;
        return cut >= 0 ? newestFirst.slice(0, cut) : newestFirst;
      }
      if (method === "getTransaction") return txs[params[0]] ?? null;
      throw new Error(method);
    };
    const got = await readJupiter(call, { [WSOL_FEE]: "w1", [USDC_FEE]: "c1" });
    expect(asked).toEqual({ [WSOL_FEE]: "w1", [USDC_FEE]: "c1", [USDT_FEE]: null });
    expect(got.swaps.map((s) => [s.id, s.leg])).toEqual([
      ["u1", { mint: USDT, raw: 20_000_000n }],
      ["u2", { mint: USDT, raw: 22_014_648n }],
    ]);
    expect(got.cursor).toEqual({ [WSOL_FEE]: "w1", [USDC_FEE]: "c1", [USDT_FEE]: "u2" });
  });
});

function jupiterKind(data) {
  const d = unbase58(data);
  return d.subarray(8, 16).toString("hex") === "40c6cde8260871e2" ? "swap" : "other";
}

describe("Ethereum pair: the WETH leg of each Swap log", () => {
  it("adds up to the hand read: 29 swaps, 0.47798520913451736 WETH, 4 by the bot", () => {
    const pair = EVM_CHAINS.ethereum;
    let wei = 0n;
    let bot = 0;
    for (const log of FX.evmLogs) {
      const { raw, sender } = evmSwapLeg(log, 1);
      wei += raw;
      if (pair.bots.has(sender)) bot++;
    }
    expect(FX.evmLogs).toHaveLength(29);
    expect(wei).toBe(477_985_209_134_517_365n);
    expect(bot).toBe(4);
  });

  it("has no WETH leg on a pair without WETH", () => {
    expect(evmSwapLeg(FX.evmLogs[0], null).raw).toBeNull();
  });
});

// A fake Solana RPC over the fixtures: one pool with three transactions, after any `others`
// the program also owns.
function fakeSolana(sigs, txs, others = []) {
  const calls = [];
  const call = async (method, params) => {
    calls.push([method, params]);
    if (method === "getProgramAccounts") return [...others, { pubkey: SOL_BAYLA.address, account: { data: [FX.pool_solBayla, "base64"] } }];
    if (method === "getSignaturesForAddress") {
      const until = params[1].until;
      const newestFirst = [...sigs].reverse();
      const cut = until ? newestFirst.findIndex((s) => s.signature === until) : -1;
      return cut >= 0 ? newestFirst.slice(0, cut) : newestFirst;
    }
    if (method === "getTransaction") {
      const tx = txs[params[0]] ?? null;
      // Like a node: a transaction newer than the version asked for is refused, not returned.
      if (tx && typeof tx.version === "number" && !(tx.version <= params[1].maxSupportedTransactionVersion)) {
        throw new Error(`getTransaction: {"code":-32015,"message":"Transaction version (${tx.version}) is not supported by the requesting client."}`);
      }
      return tx;
    }
    throw new Error(method);
  };
  return { call, calls };
}

// A node that lists `sig` and then does not give it, `times` times, before it does.
function slipping(call, sig, times) {
  return async (method, params) => {
    if (method === "getTransaction" && params[0] === sig && times-- > 0) return null;
    return call(method, params);
  };
}

describe("the Solana cursor: each run reads only what is new", () => {
  const sigs = [
    { signature: "a", err: null },
    { signature: "b", err: null },
    { signature: "c", err: { InstructionError: [0, "x"] } },
  ];
  const txs = { a: FX.poolDeposit, b: FX.poolSolIn };

  it("counts the swap once across two runs, starting the second at the first's last signature", async () => {
    const f = fakeSolana(sigs, txs);
    const first = await readSolanaPools(f.call, {});
    expect(first.swaps).toHaveLength(1);
    expect(first.cursor[SOL_BAYLA.address]).toBe("c");
    const second = await readSolanaPools(f.call, first.cursor);
    expect(second.swaps).toHaveLength(0);
    const lastList = f.calls.filter(([m]) => m === "getSignaturesForAddress").at(-1);
    expect(lastList[1][1].until).toBe("c");
  });

  it("reads only the program's pool accounts: an empty account of a pool's size is neither read nor counted", async () => {
    const empty = base58(Buffer.alloc(32, 9));
    const f = fakeSolana(sigs, txs, [{ pubkey: empty, account: { data: [Buffer.alloc(637).toString("base64"), "base64"] } }]);
    const got = await readSolanaPools(f.call, {});
    expect(got.swaps).toHaveLength(1);
    expect(got.cursor).toEqual({ [SOL_BAYLA.address]: "c", kept: { [SOL_BAYLA.address]: { from: 0, at: "c" } } });
    expect(f.calls.filter(([m, p]) => m === "getSignaturesForAddress" && p[0] !== SOL_BAYLA.address)).toEqual([]);
  });

  it("throws on a listed account of another size, so a run never says it counted a pool it could not read", async () => {
    const odd = base58(Buffer.alloc(32, 8));
    const cut = Buffer.from(FX.pool_solBayla, "base64").subarray(0, 600).toString("base64");
    for (const [data, size] of [[cut, 600], ["", 0]]) {
      const f = fakeSolana(sigs, txs, [{ pubkey: odd, account: { data: [data, "base64"] } }]);
      await expect(readSolanaPools(f.call, {})).rejects.toThrow(new RegExp(`${odd} is ${size} bytes, not 637`));
    }
  });

  it("reads a version 1 transaction (on mainnet in our pools since 2026-11-05) and counts its swap", async () => {
    const f = fakeSolana(sigs, { a: FX.poolDeposit, b: { ...FX.poolSolIn, version: 1 } });
    const got = await readSolanaPools(f.call, {});
    expect(got.swaps).toHaveLength(1);
    expect(got.cursor[SOL_BAYLA.address]).toBe("c");
  });

  it("throws when a transaction does not come back after three asks, so the cursor is not moved past it", async () => {
    const f = fakeSolana(sigs, { a: FX.poolDeposit });
    const waits = [];
    await expect(readSolanaPools(f.call, {}, { wait: async (ms) => waits.push(ms) })).rejects.toThrow(/transaction b did not come back, asked 3 times/);
    expect(f.calls.filter(([m, p]) => m === "getTransaction" && p[0] === "b")).toHaveLength(3);
    expect(waits).toEqual([2000, 4000]);
  });

  it("a transaction the node did not give is asked again, and counted when it comes back", async () => {
    const f = fakeSolana(sigs, { a: FX.poolDeposit, b: FX.poolSolIn });
    const waits = [];
    const got = await readSolanaPools(slipping(f.call, "b", 2), {}, { wait: async (ms) => waits.push(ms) });
    expect(got.swaps).toEqual([expect.objectContaining({ id: "b" })]);
    expect(waits).toEqual([2000, 4000]);
  });
});

describe("the EVM cursor: finalized blocks, each read once, in windows", () => {
  const PAIR = "0x55875887b43c2e23ae424af0fc8606fdb058a481";
  const WETH = EVM_CHAINS.ethereum.weth.toLowerCase();
  function fakeEvm({ head, pairs }) {
    const ranges = [];
    const call = async (method, params) => {
      if (method === "eth_getBlockByNumber") return { number: "0x" + head.toString(16), timestamp: "0x6a000000" };
      if (method === "eth_getLogs") {
        const from = Number(params[0].fromBlock);
        const to = Number(params[0].toBlock);
        ranges.push([from, to]);
        return FX.evmLogs.filter((l) => Number(l.blockNumber) >= from && Number(l.blockNumber) <= to);
      }
      const data = params[0].data;
      if (data === "0x574f2ba3") return "0x" + (OPENING.has(params[0].to.toLowerCase()) ? 0 : pairs).toString(16).padStart(64, "0");
      if (data.startsWith("0x1e3dd18b")) return "0x" + PAIR.slice(2).padStart(64, "0");
      if (data === "0x0dfe1681") return "0x" + "420698cfdeddea6bc78d59bc17798113ad278f9d".padStart(64, "0");
      if (data === "0xd21220a7") return "0x" + WETH.slice(2).padStart(64, "0");
      throw new Error(data);
    };
    return { call, ranges };
  }

  it("reads from the start block to the finalized head with no gap and no overlap, then from head + 1", async () => {
    const head = 26_227_630;
    const f = fakeEvm({ head, pairs: 1 });
    const first = await readEvmChain(f.call, EVM_CHAINS.ethereum, null);
    expect(first.swaps).toHaveLength(29);
    expect(first.cursor).toEqual({ block: head, pairs: [{ address: PAIR, factory: ETH_FACTORY, tokens: [TOWELI, WETH], wethSide: 1 }] });
    expect(f.ranges[0][0]).toBe(EVM_CHAINS.ethereum.startBlock);
    for (let i = 1; i < f.ranges.length; i++) expect(f.ranges[i][0]).toBe(f.ranges[i - 1][1] + 1);
    expect(f.ranges.at(-1)[1]).toBe(head);
    expect(Math.max(...f.ranges.map(([a, b]) => b - a + 1))).toBeLessThanOrEqual(5000);

    const g = fakeEvm({ head: head + 10, pairs: 1 });
    const second = await readEvmChain(g.call, EVM_CHAINS.ethereum, first.cursor);
    expect(g.ranges).toEqual([[head + 1, head + 10]]);
    expect(second.swaps).toHaveLength(0);
  });

  it("with no pairs, reads no logs and moves to the head", async () => {
    const f = fakeEvm({ head: 900, pairs: 0 });
    const r = await readEvmChain(f.call, EVM_CHAINS.base, null);
    expect(f.ranges).toEqual([]);
    expect(r.cursor).toEqual({ block: 900, pairs: [] });
  });
});

// The first live run (2026-10-22): Blockscout was 9 blocks behind the finalized head, and
// Base's first pair had no start block. An RPC here refuses what `refuses(from, to)` says.
describe("old ranges: Blockscout up to what it has indexed, else smaller RPC windows", () => {
  const PAIR = "0x55875887b43c2e23ae424af0fc8606fdb058a481";
  const lastLog = Math.max(...FX.evmLogs.map((l) => Number(l.blockNumber)));
  const inRange = (from, to) => FX.evmLogs.filter((l) => Number(l.blockNumber) >= from && Number(l.blockNumber) <= to);
  function rpc({ head, refuses, weth = EVM_CHAINS.ethereum.weth }) {
    const ranges = [];
    const call = async (method, params) => {
      if (method === "eth_getBlockByNumber") return { number: "0x" + head.toString(16), timestamp: "0x6a000000" };
      if (method === "eth_getLogs") {
        const from = Number(params[0].fromBlock);
        const to = Number(params[0].toBlock);
        if (refuses(from, to)) throw new Error("refused");
        ranges.push([from, to]);
        return inRange(from, to);
      }
      const data = params[0].data;
      if (data === "0x574f2ba3") return "0x" + (OPENING.has(params[0].to.toLowerCase()) ? "0" : "1").padStart(64, "0");
      if (data.startsWith("0x1e3dd18b")) return "0x" + PAIR.slice(2).padStart(64, "0");
      if (data === "0x0dfe1681") return "0x" + "420698cfdeddea6bc78d59bc17798113ad278f9d".padStart(64, "0");
      return "0x" + weth.slice(2).toLowerCase().padStart(64, "0");
    };
    return { call, ranges };
  }
  const blockscout = (indexed) => {
    const asked = [];
    const fetchImpl = async (url) => {
      if (url.includes("/api/v2/")) return new Response(JSON.stringify([{ height: indexed }]));
      const u = new URL(url);
      const from = Number(u.searchParams.get("fromBlock"));
      const to = Number(u.searchParams.get("toBlock"));
      asked.push([from, to]);
      const result = inRange(from, to);
      return new Response(JSON.stringify(result.length ? { status: "1", message: "OK", result } : { status: "0", message: "No logs found", result: [] }));
    };
    return { fetchImpl, asked };
  };

  it("reads Blockscout only up to the block it has indexed, and the newest blocks from the RPC", async () => {
    const head = lastLog + 50;
    const f = rpc({ head, refuses: (from) => from < head - 20_000 });
    const bs = blockscout(head - 9);
    const r = await readEvmChain(f.call, EVM_CHAINS.ethereum, null, { fetchImpl: bs.fetchImpl });
    expect(r.swaps).toHaveLength(29);
    expect(new Set(r.swaps.map((s) => s.id)).size).toBe(29);
    expect(bs.asked).toEqual([[EVM_CHAINS.ethereum.startBlock, head - 9]]);
    expect(f.ranges).toEqual([[head - 8, head]]);
    expect(r.cursor.block).toBe(head);
  });

  it("without Blockscout, shrinks the window to 100 blocks instead of giving up", async () => {
    const head = lastLog + 50;
    const from = head - 999;
    const f = rpc({ head, refuses: (a, b) => b - a + 1 > 100 });
    const down = async () => new Response("<html>Just a moment...</html>", { status: 403 });
    const r = await readEvmChain(f.call, EVM_CHAINS.ethereum, { block: from - 1, pairs: [{ address: PAIR, wethSide: 1 }] }, { fetchImpl: down });
    expect(r.swaps).toHaveLength(inRange(from, head).length);
    expect(r.swaps.length).toBeGreaterThan(0);
    expect(f.ranges[0][0]).toBe(from);
    expect(f.ranges.at(-1)[1]).toBe(head);
    expect(Math.max(...f.ranges.map(([a, b]) => b - a + 1))).toBe(100);
  });

  it("starts Base at the block its first pair was created", async () => {
    const f = rpc({ head: 52_884_800, refuses: () => false, weth: EVM_CHAINS.base.weth });
    const r = await readEvmChain(f.call, EVM_CHAINS.base, null, { fetchImpl: async () => new Response("", { status: 403 }) });
    expect(f.ranges[0][0]).toBe(52_884_793);
    expect(r.cursor.pairs).toEqual([
      { address: PAIR, factory: EVM_CHAINS.base.factories[0].toLowerCase(), tokens: [TOWELI, EVM_CHAINS.base.weth.toLowerCase()], wethSide: 1 },
    ]);
  });
});

// GitHub's runners, 2026-10-22: Base's backfill (about 450 windows of 100 blocks) got HTTP 429
// partway through, every run, and a run that stopped saved nothing, so it never caught up.
describe("a backfill that is throttled partway keeps what it read and resumes", () => {
  const PAIR = "0x55875887b43c2e23ae424af0fc8606fdb058a481";
  const lastLog = Math.max(...FX.evmLogs.map((l) => Number(l.blockNumber)));
  const inRange = (from, to) => FX.evmLogs.filter((l) => Number(l.blockNumber) >= from && Number(l.blockNumber) <= to);
  const cursorAt = (block) => ({ block, pairs: [{ address: PAIR, wethSide: 1 }] });
  function rpc({ head, refuses }) {
    const ranges = [];
    const call = async (method, params) => {
      if (method === "eth_getBlockByNumber") return { number: "0x" + head.toString(16), timestamp: "0x6a000000" };
      if (method === "eth_getLogs") {
        const from = Number(params[0].fromBlock);
        const to = Number(params[0].toBlock);
        if (refuses(from, to)) throw new Error("eth_getLogs: https://mainnet.base.org HTTP 429");
        ranges.push([from, to]);
        return inRange(from, to);
      }
      return "0x" + "1".padStart(64, "0");
    };
    return { call, ranges };
  }
  const noBlockscout = async () => new Response("", { status: 403 });

  it("returns the swaps it read and a cursor at the last block read, with no countedTo", async () => {
    const head = lastLog + 50;
    const start = head - 999;
    const throttledFrom = head - 499;
    const f = rpc({ head, refuses: (a, b) => b - a + 1 > 100 || b >= throttledFrom });
    const r = await readEvmChain(f.call, EVM_CHAINS.ethereum, cursorAt(start - 1), { fetchImpl: noBlockscout });
    expect(r.incomplete).toMatch(/429/);
    expect(r.countedTo).toBeNull();
    expect(r.cursor.block).toBe(throttledFrom - 1);
    expect(r.swaps).toHaveLength(inRange(start, throttledFrom - 1).length);

    const g = rpc({ head, refuses: (a, b) => b - a + 1 > 100 });
    const next = await readEvmChain(g.call, EVM_CHAINS.ethereum, r.cursor, { fetchImpl: noBlockscout });
    expect(g.ranges[0][0]).toBe(throttledFrom);
    expect(next.incomplete).toBeUndefined();
    expect(next.cursor.block).toBe(head);
    expect(r.swaps.length + next.swaps.length).toBe(inRange(start, head).length);
  });

  it("stops when the run's time is up, and says so", async () => {
    const head = lastLog + 50;
    const f = rpc({ head, refuses: (a, b) => b - a + 1 > 100 });
    let clock = 0;
    const r = await readEvmChain(f.call, EVM_CHAINS.ethereum, cursorAt(head - 1000), {
      fetchImpl: noBlockscout,
      deadline: 3,
      now: () => clock++,
    });
    expect(r.incomplete).toMatch(/out of time/);
    expect(r.cursor.block).toBe(f.ranges.at(-1)[1]);
    expect(r.cursor.block).toBeLessThan(head);
  });

  it("saves a partial first read, and the source still counts as never counted", async () => {
    const db = fakeDb();
    const readers = { base: async () => ({ swaps: oneUsdcSwap, cursor: { block: 9, pairs: [] }, countedTo: null, incomplete: "HTTP 429" }) };
    expect(await main({ env, fetchImpl: db.fetchImpl, deps: {}, sources: ["base"], readers, ...quiet })).toBe(1);
    const row = db.rows.get("base");
    expect(row).toMatchObject({ swaps: 1, usd: 3, cursor: { block: 9, pairs: [] }, counted_to: null, last_ok_at: null });
    expect(row.last_error).toMatch(/resumes next run/);
    const others = VOLUME_SOURCES.filter((x) => x !== "base").map((source) => ({
      source, swaps: 1, usd: 1, counted_to: "2026-10-22T05:00:00Z", last_ok_at: "2026-10-22T05:00:00Z",
    }));
    expect(summarize([...others, row], Date.parse("2026-10-22T05:10:00Z"))).toEqual({ state: "unread" });
  });

  it("after the first full count, a partial read keeps when it was last complete", async () => {
    const db = fakeDb([{ source: "base", swaps: 5, usd: 50, cursor: { block: 1, pairs: [] }, counted_to: "2026-10-22T04:00:00Z", last_ok_at: "2026-10-22T04:05:00Z", version: 3 }]);
    const readers = { base: async () => ({ swaps: oneUsdcSwap, cursor: { block: 7, pairs: [] }, countedTo: null, incomplete: "HTTP 429" }) };
    await main({ env, fetchImpl: db.fetchImpl, deps: {}, sources: ["base"], readers, ...quiet });
    expect(db.rows.get("base")).toMatchObject({ swaps: 6, cursor: { block: 7 }, counted_to: "2026-10-22T04:00:00Z", last_ok_at: "2026-10-22T04:05:00Z", version: 4 });
  });
});

describe("the EVM RPC: patient with a rate limit, quick with a refusal", () => {
  const ok = () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x1" }));
  it("waits longer after a 429 than the old 2, 4 and 6 seconds, then succeeds", async () => {
    let n = 0;
    const waits = [];
    const fetchImpl = async () => (++n <= 2 ? new Response("Too Many Requests", { status: 429 }) : ok());
    const call = evmRpc({ fetchImpl, rpcs: ["https://a"], wait: async (ms) => waits.push(ms) });
    expect(await call("eth_blockNumber", [])).toBe("0x1");
    expect(waits).toEqual([5000, 15000]);
  });

  it("does not wait on a range every endpoint refuses", async () => {
    const waits = [];
    const refuse = async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: 35, message: "ranges over 10000 blocks are not supported on free plan" } }), { status: 400 });
    const call = evmRpc({ fetchImpl: refuse, rpcs: ["https://a", "https://b"], wait: async (ms) => waits.push(ms) });
    await expect(call("eth_getLogs", [{}])).rejects.toThrow(/ranges over/);
    expect(waits).toEqual([]);
  });
});

describe("Blockscout, for ranges the RPCs no longer serve", () => {
  const PAIR = "0x55875887b43c2e23ae424af0fc8606fdb058a481";
  const answer = (indexed, logs) => async (url) =>
    new Response(JSON.stringify(url.includes("/api/v2/") ? [{ height: indexed }] : logs));

  it("takes its OK answer and its exact 'No logs found' answer", async () => {
    const ok = await blockscoutLogs("https://bs", PAIR, 1, 100, answer(200, { status: "1", message: "OK", result: FX.evmLogs }));
    expect(ok).toHaveLength(29);
    const none = await blockscoutLogs("https://bs", PAIR, 1, 100, answer(200, { status: "0", message: "No logs found", result: [] }));
    expect(none).toEqual([]);
  });

  it("refuses any other empty answer, so a rate limit never reads as no swaps", async () => {
    const limited = answer(200, { status: "0", message: "Too many requests", result: [] });
    await expect(blockscoutLogs("https://bs", PAIR, 1, 100, limited)).rejects.toThrow(/getLogs/);
  });

  it("refuses a range past the block it has indexed", async () => {
    const lagging = answer(99, { status: "0", message: "No logs found", result: [] });
    await expect(blockscoutLogs("https://bs", PAIR, 1, 100, lagging)).rejects.toThrow(/indexed to 99/);
  });
});

describe("valuation: once, at the price of the run that first sees the swap", () => {
  it("adds new swaps to the old totals without revaluing them", async () => {
    const row = { swaps: 5, usd: 100, unpriced: 0, bot_swaps: 1, bot_usd: 10 };
    const swaps = [
      { leg: { mint: SOL_MINT, raw: 500_000_000n }, payer: "bot" },
      { leg: { mint: USDC_MINT, raw: 2_500_000n }, payer: "x" },
      { leg: null, payer: "x" },
    ];
    const t = await addUp(row, swaps, async () => 200, new Set(["bot"]));
    expect(t).toEqual({ swaps: 8, usd: 202.5, unpriced: 1, bot_swaps: 2, bot_usd: 110 });
  });

  it("values WETH at the ETH price and USDC as dollars", () => {
    expect(legUsd({ mint: "WETH", raw: 10n ** 18n }, { ETH: 2400 })).toBe(2400);
    expect(legUsd({ mint: USDC_MINT, raw: 1_000_000n }, {})).toBe(1);
  });

  it("refuses two price quotes that disagree by more than 3%", async () => {
    const reply = (a, b) => async (url) =>
      new Response(JSON.stringify(url.includes("coinbase") ? { data: { amount: String(a) } } : { solana: { usd: b } }));
    await expect(spotPrice("SOL", reply(100, 110))).rejects.toThrow(/disagree/);
    await expect(spotPrice("SOL", reply(100, 101))).resolves.toBe(100);
  });
});

// A fake PostgREST that keeps rows by source and honours `version=eq.N`.
// venue_volume's NOT NULL columns (028): Postgres refuses a null in any of them, so the fake does too.
const NOT_NULL = ["source", "swaps", "usd", "unpriced", "bot_swaps", "bot_usd", "cursor", "version"];
function fakeDb(initial = [], { orders = [], swapsTable = true, keepStatus = 201 } = {}) {
  const rows = new Map(initial.map((r) => [r.source, { ...r }]));
  const writes = [];
  // venue_pool_swaps (034): absent before it is applied; its key keeps each pool and signature once.
  const kept = new Map();
  const fetchImpl = vi.fn(async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method ?? "GET";
    if (u.pathname.endsWith("/venue_pool_swaps")) {
      if (!swapsTable) return new Response(JSON.stringify({ code: "PGRST205" }), { status: 404 });
      if (method === "GET") return new Response("[]", { status: 200 });
      writes.push({ method, url: u.pathname + u.search, body: JSON.parse(init.body), prefer: init.headers?.Prefer });
      if (keepStatus !== 201) return new Response("{}", { status: keepStatus });
      // Its three columns are NOT NULL, block_time > 0.
      if (JSON.parse(init.body).some((r) => !r.pool || !r.signature || !(r.block_time > 0))) return new Response(JSON.stringify({ code: "23502" }), { status: 400 });
      for (const r of JSON.parse(init.body)) if (!kept.has(`${r.pool}:${r.signature}`)) kept.set(`${r.pool}:${r.signature}`, r);
      return new Response("", { status: 201 });
    }
    if (method === "GET" && u.pathname.endsWith("/native_orders")) return new Response(JSON.stringify(orders), { status: 200 });
    if (method === "GET") return new Response(JSON.stringify([...rows.values()]), { status: 200 });
    const body = JSON.parse(init.body);
    writes.push({ method, url: u.pathname + u.search, body });
    const nulls = NOT_NULL.filter((k) => k in body && body[k] === null);
    if (nulls.length) return new Response(JSON.stringify({ code: "23502", message: `null value in column "${nulls[0]}"` }), { status: 400 });
    if (method === "POST") {
      if (rows.has(body.source)) return new Response("{}", { status: 409 });
      rows.set(body.source, body);
      return new Response(JSON.stringify([body]), { status: 201 });
    }
    const source = u.searchParams.get("source").replace("eq.", "");
    const version = u.searchParams.get("version");
    const row = rows.get(source);
    if (!row || (version && `eq.${row.version}` !== version)) return new Response("[]", { status: 200 });
    Object.assign(row, body);
    return new Response(JSON.stringify([row]), { status: 200 });
  });
  return { rows, writes, kept, fetchImpl };
}
const env = { SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_KEY: "service" };
const quiet = { log: () => {}, error: () => {} };
const reader = (swaps, cursor) => async () => ({ swaps, cursor, countedTo: "2026-10-19T16:00:00.000Z" });
const oneUsdcSwap = [{ leg: { mint: USDC_MINT, raw: 3_000_000n }, payer: "x" }];

describe("main: totals and cursor are written together, or not at all", () => {
  it("first run inserts each row with its totals, cursor and counted_to in one request", async () => {
    const db = fakeDb();
    const code = await main({ env, fetchImpl: db.fetchImpl, deps: {}, sources: ["jupiter"], readers: { jupiter: reader(oneUsdcSwap, { k: "sig" }) }, ...quiet });
    expect(code).toBe(0);
    expect(db.writes).toHaveLength(1);
    expect(db.writes[0].body).toMatchObject({ source: "jupiter", swaps: 1, usd: 3, cursor: { k: "sig" }, counted_to: "2026-10-19T16:00:00.000Z", version: 1, last_error: null });
  });

  it("a later run writes only at the version it read, and bumps it", async () => {
    const db = fakeDb([{ source: "jupiter", swaps: 1, usd: 3, unpriced: 0, bot_swaps: 0, bot_usd: 0, cursor: { k: "sig" }, version: 4 }]);
    let seen;
    const readers = { jupiter: async (cursor) => ((seen = cursor), reader(oneUsdcSwap, { k: "sig2" })()) };
    expect(await main({ env, fetchImpl: db.fetchImpl, deps: {}, sources: ["jupiter"], readers, ...quiet })).toBe(0);
    expect(seen).toEqual({ k: "sig" });
    expect(db.writes[0].url).toContain("version=eq.4");
    expect(db.rows.get("jupiter")).toMatchObject({ swaps: 2, usd: 6, version: 5, cursor: { k: "sig2" } });
  });

  // Two counters run (Vercel every five minutes, GitHub hourly), so losing this race is
  // ordinary: the winner read the same swaps from the same cursor and counted them.
  it("writes nothing when another run moved the version first, and stays green with no error recorded", async () => {
    const db = fakeDb([{ source: "jupiter", swaps: 1, usd: 3, cursor: {}, version: 4 }]);
    const readers = {
      jupiter: async () => {
        db.rows.get("jupiter").version = 5; // a second run wrote meanwhile
        return reader(oneUsdcSwap, { k: "x" })();
      },
    };
    expect(await main({ env, fetchImpl: db.fetchImpl, deps: {}, sources: ["jupiter"], readers, ...quiet })).toBe(0);
    expect(db.rows.get("jupiter")).toMatchObject({ swaps: 1, usd: 3, version: 5 });
    expect(db.rows.get("jupiter").last_error_at).toBeUndefined();
    expect(db.writes).toHaveLength(1);
  });

  it("a write the database refuses for any other reason still goes red", async () => {
    const db = fakeDb([{ source: "jupiter", swaps: 1, usd: 3, cursor: {}, version: 4 }]);
    const inner = db.fetchImpl;
    const fetchImpl = vi.fn(async (url, init = {}) =>
      init.method === "PATCH" && String(url).includes("version=eq.") ? new Response("{}", { status: 401 }) : inner(url, init),
    );
    const readers = { jupiter: reader(oneUsdcSwap, { k: "x" }) };
    expect(await main({ env, fetchImpl, deps: {}, sources: ["jupiter"], readers, ...quiet })).toBe(1);
    expect(db.rows.get("jupiter")).toMatchObject({ swaps: 1, usd: 3 });
    expect(db.rows.get("jupiter").last_error_at).toBeTruthy();
  });

  it("gives each source the run's budget: a short one for the five-minute Vercel run", async () => {
    const db = fakeDb([]);
    let deadline;
    const readers = { jupiter: async (_c, d) => ((deadline = d.deadline), reader([], { k: "s" })()) };
    const before = Date.now();
    await main({ env, fetchImpl: db.fetchImpl, deps: {}, sources: ["jupiter"], readers, budgetMs: 20_000, ...quiet });
    expect(deadline - before).toBeGreaterThanOrEqual(20_000);
    expect(deadline - before).toBeLessThan(25_000);
    // Less when the run itself has less left.
    const second = Date.now();
    await main({ env, fetchImpl: db.fetchImpl, deps: {}, sources: ["jupiter"], readers, budgetMs: 20_000, runMs: 5_000, ...quiet });
    expect(deadline - second).toBeGreaterThan(4_000);
    expect(deadline - second).toBeLessThan(6_000);
  });

  // A source's budget is checked only between reads, and the Solana readers never check it:
  // one stuck RPC call ran the Vercel count past its 120-second cap and lost every source after it.
  it("a source still reading when the run's time is up is let go unsaved, and the rest wait for the next run", async () => {
    const db = fakeDb([{ source: "jupiter", swaps: 1, usd: 3, unpriced: 0, bot_swaps: 0, bot_usd: 0, cursor: { k: "old" }, version: 2 }]);
    const errors = [];
    const readers = { jupiter: () => new Promise(() => {}), ethereum: reader([], { block: 9, pairs: [] }) };
    const code = await main({ env, fetchImpl: db.fetchImpl, deps: {}, sources: ["jupiter", "ethereum"], readers, runMs: 50, log: () => {}, error: (m) => errors.push(m) });
    expect(code).toBe(1);
    expect(db.rows.get("jupiter")).toMatchObject({ swaps: 1, usd: 3, cursor: { k: "old" }, version: 2 });
    expect(db.rows.get("jupiter").last_error).toMatch(/out of time/);
    expect(db.rows.has("ethereum")).toBe(false);
    expect(errors.join(" ")).toMatch(/ethereum not counted::the run was out of time before it began/);
  }, 5_000);

  // Node's timers keep their own clock and can call time up a millisecond before Date.now()
  // does. Here Date.now() reads one behind them, so the let-go fires with a millisecond left.
  it("once a source is let go, no other source starts, even with Date.now() a millisecond short", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const timersNow = Date.now;
    const t0 = timersNow();
    const behind = vi.spyOn(Date, "now").mockImplementation(() => Math.max(t0, timersNow() - 1));
    try {
      const db = fakeDb([{ source: "jupiter", swaps: 1, usd: 3, unpriced: 0, bot_swaps: 0, bot_usd: 0, cursor: { k: "old" }, version: 2 }]);
      const errors = [];
      const started = [];
      const readers = { jupiter: () => new Promise(() => {}), ethereum: (...a) => (started.push("ethereum"), reader([], { block: 9, pairs: [] })(...a)) };
      const run = main({ env, fetchImpl: db.fetchImpl, deps: {}, sources: ["jupiter", "ethereum"], readers, runMs: 50, log: () => {}, error: (m) => errors.push(m) });
      while (vi.getTimerCount() === 0) await new Promise((r) => setImmediate(r)); // jupiter is reading
      await vi.advanceTimersByTimeAsync(50);
      expect(Date.now()).toBe(t0 + 49);
      expect(await run).toBe(1);
      expect(started).toEqual([]);
      expect(db.rows.has("ethereum")).toBe(false);
      expect(errors.join(" ")).toMatch(/ethereum not counted::the run was out of time before it began/);
    } finally {
      behind.mockRestore();
      vi.useRealTimers();
    }
  });

  it("what a let-go source reads after the run ends is never written", async () => {
    const db = fakeDb([{ source: "jupiter", swaps: 1, usd: 3, unpriced: 0, bot_swaps: 0, bot_usd: 0, cursor: { k: "old" }, version: 2 }]);
    const late = new Promise((r) => setTimeout(r, 100));
    const readers = { jupiter: async () => (await late, reader(oneUsdcSwap, { k: "new" })()) };
    expect(await main({ env, fetchImpl: db.fetchImpl, deps: {}, sources: ["jupiter"], readers, runMs: 20, ...quiet })).toBe(1);
    await late;
    await new Promise((r) => setTimeout(r, 20));
    expect(db.rows.get("jupiter")).toMatchObject({ swaps: 1, usd: 3, cursor: { k: "old" }, version: 2 });
    expect(db.writes.filter((w) => w.url.includes("version=eq."))).toHaveLength(0);
  });

  // setTimeout fires at once for a wait past 2^31 ms, Infinity included.
  it("a run with no time limit waits for a slow source", async () => {
    const db = fakeDb();
    const readers = { jupiter: async () => (await new Promise((r) => setTimeout(r, 30)), reader(oneUsdcSwap, { k: "s" })()) };
    expect(await main({ env, fetchImpl: db.fetchImpl, deps: {}, sources: ["jupiter"], readers, runMs: Infinity, ...quiet })).toBe(0);
    expect(db.rows.get("jupiter")).toMatchObject({ swaps: 1, cursor: { k: "s" } });
  });

  it("a source that fails keeps its totals and cursor, records the error, and the rest still count", async () => {
    const db = fakeDb([{ source: "jupiter", swaps: 1, usd: 3, cursor: { k: "old" }, version: 2 }]);
    const readers = {
      jupiter: async () => {
        throw new Error("rpc down");
      },
      ethereum: reader([], { block: 9, pairs: [] }),
    };
    const code = await main({ env, fetchImpl: db.fetchImpl, deps: {}, sources: ["jupiter", "ethereum"], readers, ...quiet });
    expect(code).toBe(1);
    expect(db.rows.get("jupiter")).toMatchObject({ swaps: 1, usd: 3, cursor: { k: "old" }, version: 2, last_error: "rpc down" });
    expect(db.rows.get("ethereum")).toMatchObject({ swaps: 0, cursor: { block: 9, pairs: [] } });
  });

  it("before migration 028 it counts nothing and stays green; without secrets it is red", async () => {
    const missing = vi.fn(async () => new Response(JSON.stringify({ code: "PGRST205" }), { status: 404 }));
    expect(await main({ env, fetchImpl: missing, ...quiet })).toBe(0);
    expect(missing).toHaveBeenCalledTimes(1);
    expect(await main({ env: {}, fetchImpl: missing, ...quiet })).toBe(1);
  });
});

describe("pins", () => {
  // After the run's time is up, a write and an error note can still each wait DB_TIMEOUT_MS;
  // checkout and Node take about two minutes of the job's own limit.
  it("the hourly job's run ends inside the workflow's timeout-minutes", () => {
    const yml = readFileSync(join(HERE, "..", "..", ".github", "workflows", "venue-volume.yml"), "utf-8");
    const limitMs = Number(yml.match(/timeout-minutes:\s*(\d+)/)[1]) * 60_000;
    expect(RUN_BUDGET_MS + 2 * DB_TIMEOUT_MS + 2 * 60_000).toBeLessThanOrEqual(limitMs);
  });

  it("Base reads through every keyless RPC that serves its old blocks", () => {
    expect(EVM_CHAINS.base.rpcs).toEqual(expect.arrayContaining(["https://base.drpc.org", "https://base.gateway.tenderly.co"]));
  });

  it("every venue address the reader uses is in scripts/addresses.json", () => {
    const registry = readFileSync(join(HERE, "addresses.json"), "utf-8").toLowerCase();
    const used = [VENUE_PROGRAM, ...JUPITER_FEE_ACCOUNTS, ...Object.values(EVM_CHAINS).flatMap((c) => c.factories), EVM_CHAINS.ethereum.weth, NFT_LENDING.loan];
    for (const a of used) expect(registry, a).toContain(a.toLowerCase());
  });

  // The newest migration that sets the table's check decides which rows can be written.
  it("the newest migration that sets venue_volume_shape allows exactly the sources the total is made of", () => {
    const dir = join(HERE, "..", "supabase", "migrations");
    const newest = readdirSync(dir)
      .filter((f) => f.endsWith(".sql") && readFileSync(join(dir, f), "utf-8").includes("ADD CONSTRAINT venue_volume_shape"))
      .sort()
      .at(-1);
    expect(newest).toBe("033_venue_volume_hyperevm.sql");
    const sql = readFileSync(join(dir, newest), "utf-8");
    const list = sql.match(/source IN \(([^)]*)\)/)[1].match(/'([a-z-]+)'/g).map((s) => s.slice(1, -1));
    // As committed: the seven, and HyperEVM since its venue was deployed (2026-11-25).
    expect(list).toEqual([...volumeSources(hyperEvmCounted())]);
    expect(list).toEqual([...VOLUME_SOURCES, "hyperevm"]);
  });
});

// 2026-11-13 audit: what the counter missed. Each `it` fails on the code before that day.
describe("every factory, every chain's WETH", () => {
  const PAIR = "0x55875887b43c2e23ae424af0fc8606fdb058a481";
  const evm = ({ head, made, tokens, logs = [] }) => {
    const calls = [];
    const call = async (method, params) => {
      calls.push([method, params[0]?.to ?? null, params[0]?.data ?? null]);
      if (method === "eth_getBlockByNumber") return { number: "0x" + head.toString(16), timestamp: "0x6a000000" };
      if (method === "eth_getLogs") {
        const from = Number(params[0].fromBlock);
        const to = Number(params[0].toBlock);
        return logs.filter((l) => params[0].address.includes(l.address) && Number(l.blockNumber) >= from && Number(l.blockNumber) <= to);
      }
      const { to, data } = params[0];
      const list = made[to.toLowerCase()] ?? [];
      if (data === "0x574f2ba3") return "0x" + list.length.toString(16).padStart(64, "0");
      if (data.startsWith("0x1e3dd18b")) return "0x" + list[Number("0x" + data.slice(10))].slice(2).padStart(64, "0");
      const t = tokens[to.toLowerCase()];
      if (t && data === "0x0dfe1681") return "0x" + t[0].slice(2).padStart(64, "0");
      if (t && data === "0xd21220a7") return "0x" + t[1].slice(2).padStart(64, "0");
      throw new Error("unexpected " + to + " " + data);
    };
    return { call, calls };
  };

  it("counts the swaps of a pair made by the factory that charges to open a pool", async () => {
    const [first, opening] = EVM_CHAINS.ethereum.factories.map((f) => f.toLowerCase());
    const WETH = EVM_CHAINS.ethereum.weth.toLowerCase();
    const head = 26_227_630;
    const f = evm({ head, made: { [first]: [], [opening]: [PAIR] }, tokens: { [PAIR]: [TOWELI, WETH] }, logs: FX.evmLogs });
    const r = await readEvmChain(f.call, EVM_CHAINS.ethereum, { block: 25_263_331, pairs: [] });
    expect(r.swaps).toHaveLength(29);
    expect(r.swaps.every((s) => s.leg?.mint === "WETH")).toBe(true);
    expect(r.cursor.pairs).toEqual([{ address: PAIR, factory: opening, tokens: [TOWELI, WETH], wethSide: 1 }]);
  });

  // Robinhood's WETH was unset: its WETH/DODO pair was saved with no WETH side, and its 381
  // swaps (0.49 WETH by 2026-11-13) were counted with no dollars.
  it("reads a saved pair with no WETH side again, so Robinhood's WETH/DODO swaps carry their WETH", async () => {
    const RH_PAIR = "0xfa04b2bbc847a322efaa3551bfc07b18f394c067";
    const DODO = "0x384b028739f8b2c5d187bca0bbe20bd04d72f00d";
    const WETH = EVM_CHAINS.robinhood.weth.toLowerCase();
    const [first] = EVM_CHAINS.robinhood.factories.map((x) => x.toLowerCase());
    const swap = { ...FX.evmLogs[0], address: RH_PAIR, blockNumber: "0x" + (113_000_001).toString(16) };
    const f = evm({ head: 113_000_010, made: { [first]: [RH_PAIR] }, tokens: { [RH_PAIR]: [WETH, DODO] }, logs: [swap] });
    const r = await readEvmChain(f.call, EVM_CHAINS.robinhood, { block: 113_000_000, pairs: [{ address: RH_PAIR, wethSide: null }] });
    expect(r.cursor.pairs).toEqual([{ address: RH_PAIR, factory: first, tokens: [WETH, DODO], wethSide: 0 }]);
    expect(r.swaps).toHaveLength(1);
    const raw = evmSwapLeg(swap, 0).raw;
    expect(raw > 0n).toBe(true);
    expect(r.swaps[0].leg).toEqual({ mint: "WETH", raw });
  });

  it("never reads a saved pair's coins again once its WETH side is known", async () => {
    const [first] = EVM_CHAINS.ethereum.factories.map((x) => x.toLowerCase());
    const f = evm({ head: 1, made: { [first]: [PAIR] }, tokens: {} });
    const pairs = await listPairs(f.call, EVM_CHAINS.ethereum, [{ address: PAIR, wethSide: 1 }]);
    expect(pairs).toEqual([{ address: PAIR, factory: first, wethSide: 1 }]);
    expect(f.calls.filter(([, to]) => to === PAIR)).toEqual([]);
  });
});

describe("NFT Lending: each new loan's WETH", () => {
  const head = 26_400_000;
  const loanCall = (logs) => {
    const ranges = [];
    const call = async (method, params) => {
      if (method === "eth_getBlockByNumber") return { number: "0x" + head.toString(16), timestamp: "0x6a000000" };
      if (method === "eth_getLogs") {
        const from = Number(params[0].fromBlock);
        const to = Number(params[0].toBlock);
        ranges.push([from, to, params[0].address, params[0].topics]);
        return logs.filter((l) => Number(l.blockNumber) >= from && Number(l.blockNumber) <= to);
      }
      throw new Error(method);
    };
    return { call, ranges };
  };

  it("names LoanEmitted by the topic of the ABI the site uses", async () => {
    const { toEventSelector } = await import("viem");
    const mod = await import("../src/lib/gondi/abi.js");
    const abi = Object.values(mod).find(Array.isArray);
    const event = abi.find((e) => e.type === "event" && e.name === "LoanEmitted");
    expect(LOAN_EMITTED_TOPIC).toBe(toEventSelector(event));
    expect(event.inputs.some((i) => i.indexed)).toBe(false);
  });

  it("reads the first real loan: its borrower, WETH and 0.0174 principal", () => {
    expect(loanEmitted(LOANS.logs[0])).toEqual({
      borrower: "0xb88fdc6d47d9a19ba068c78fd5477f64cff283dc",
      coin: EVM_CHAINS.ethereum.weth.toLowerCase(),
      principal: 17_400_000_000_000_000n,
    });
  });

  it("counts each loan from the loan contract's birth block, then reads on from the head", async () => {
    const f = loanCall(LOANS.logs);
    const first = await readNftLoans(f.call, null);
    expect(f.ranges[0][0]).toBe(NFT_LENDING.startBlock);
    expect(f.ranges.every(([, , address, topics]) => address[0] === NFT_LENDING.loan.toLowerCase() && topics[0] === LOAN_EMITTED_TOPIC)).toBe(true);
    const log = LOANS.logs[0];
    expect(first.swaps).toEqual([{ leg: { mint: "WETH", raw: 17_400_000_000_000_000n }, payer: "0xb88fdc6d47d9a19ba068c78fd5477f64cff283dc", id: log.transactionHash + ":" + log.logIndex }]);
    expect(first.cursor).toEqual({ block: head });
    const totals = await addUp(null, first.swaps, async () => 2000, new Set());
    expect(totals).toMatchObject({ swaps: 1, usd: 34.8, unpriced: 0 });

    const g = loanCall(LOANS.logs);
    const second = await readNftLoans(g.call, first.cursor);
    expect(second.swaps).toEqual([]);
  });

  it("is a source of the total, read through Ethereum's RPCs", async () => {
    const f = loanCall(LOANS.logs);
    const got = await READERS["nft-lending"](null, { evm: (name) => (name === "ethereum" ? f.call : null) });
    expect(got.swaps).toHaveLength(1);
    expect(VOLUME_SOURCES).toContain("nft-lending");
  });
});

describe("island coins: a swap with no SOL, USDC or USDT leg is valued on its island coin", () => {
  const BRAINLET = ISLAND_COINS.find((c) => c.symbol === "BRAINLET").mint;
  const SOY = ISLAND_COINS.find((c) => c.symbol === "SOY").mint;
  // A BRAINLET/SOY pool (7JZ4Qnjh…, 15 transactions by 2026-11-13): 2 SOY in, 30 BRAINLET out.
  const tx = txOf("trader", [call(VENUE_PROGRAM, "swap_base_input", [move("traderSoy", "v1", 2_000_000), move("v0", "traderBrainlet", 30_000_000)])]);

  it("names the same island coins as the pool index, in its order", async () => {
    const { QUOTE_COINS } = await import("../api/_lib/pool-index.js");
    expect(ISLAND_COINS.map((c) => c.mint)).toEqual(QUOTE_COINS.slice(2).map((c) => c.mint));
  });

  it("gives each island coin its mint's own decimals, as the site's pairing coins have them", async () => {
    const { QUOTE_COINS } = await import("../src/lib/solana/lp/quotes.ts");
    expect(ISLAND_COINS.map((c) => [c.symbol, c.decimals])).toEqual(QUOTE_COINS.slice(2).map((q) => [q.symbol, q.decimals]));
  });

  // Every coin had 6 decimals, so 6 was written once for all of them: a coin with 9 would have
  // been counted a thousand times over in the one volume figure.
  it("values an island coin's leg at that coin's own decimals, never a fixed 6", () => {
    const nineDecimalSoy = ISLAND_COINS.map((c) => (c.mint === SOY ? { ...c, decimals: 9 } : c));
    expect(legUsd({ mint: SOY, raw: 2_000_000_000n }, { [SOY]: 0.5 }, nineDecimalSoy)).toBe(1);
    expect(legUsd({ mint: SOY, raw: 2_000_000n }, { [SOY]: 0.5 })).toBe(1);
  });

  it("asks Jupiter for at most 50 coins at a time, and puts the answers together", async () => {
    const many = Array.from({ length: 120 }, (_, i) => ({ symbol: `C${i}`, mint: base58(Buffer.from(Array.from({ length: 32 }, (_, j) => (j === 0 ? i + 1 : 5)))), decimals: 6 }));
    const asked = [];
    const fetchImpl = async (url) => {
      const ids = new URL(url).searchParams.get("ids").split(",");
      asked.push(ids.length);
      return new Response(JSON.stringify(Object.fromEntries(ids.map((m) => [m, { usdPrice: 2 }]))));
    };
    const prices = await islandPrices(fetchImpl, "", many);
    expect(asked).toEqual([50, 50, 20]);
    expect(Object.values(prices)).toEqual(many.map(() => 2));
    expect(PRICE_IDS_MAX).toBe(50);
  });

  it("gives an island-coin pool's swap its higher-ranked coin as the leg, at that coin's market price", async () => {
    const hit = poolSwap(tx, { vault0: "v0", vault1: "v1", mint0: BRAINLET, mint1: SOY });
    expect(hit).toEqual({ leg: { mint: SOY, raw: 2_000_000n }, payer: "trader" });
    const asked = [];
    const totals = await addUp(null, [hit], async (sym) => (asked.push(sym), 0.5), new Set());
    expect(asked).toEqual([SOY]);
    expect(totals).toMatchObject({ swaps: 1, usd: 1, unpriced: 0 });
    expect(legUsd(hit.leg, { [SOY]: null })).toBeNull();
  });

  it("reads all five prices from Jupiter at once, the keyed host first when its key is set", async () => {
    const seen = [];
    const fetchImpl = async (url, init) => {
      seen.push([new URL(url).host, init.headers["x-api-key"] ?? null]);
      if (new URL(url).host === "api.jup.ag") return new Response("busy", { status: 429 });
      return new Response(JSON.stringify({ [SOY]: { usdPrice: 0.0002 } }));
    };
    const prices = await islandPrices(fetchImpl, "k");
    expect(seen).toEqual([["api.jup.ag", "k"], ["lite-api.jup.ag", null]]);
    expect(prices[SOY]).toBe(0.0002);
    expect(prices[BRAINLET]).toBeNull();
    await expect(islandPrices(async () => new Response("", { status: 503 }), "")).rejects.toThrow(/no island coin price/);
  });
});

describe("the NFT order book: each sale it marked filled, at its price", () => {
  const ETH0 = "0x0000000000000000000000000000000000000000";
  const fill = (hash, at, wei, currency = ETH0, over = {}) => ({
    order_hash: hash,
    price_wei: String(wei),
    currency,
    filled_at: at,
    filled_by: "0xbuyer",
    maker: "0xseller",
    order_type: "listing",
    ...over,
  });
  const book = (rows) => {
    const asked = [];
    const db = async (path) => {
      asked.push(path);
      const u = new URL("https://db.test/rest/v1/" + path);
      const filter = u.searchParams.get("filled_at");
      const gte = filter?.startsWith("gte.") ? filter.slice(4) : null;
      const limit = Number(u.searchParams.get("limit"));
      const order = (a, b) => (a.filled_at < b.filled_at ? -1 : a.filled_at > b.filled_at ? 1 : a.order_hash < b.order_hash ? -1 : 1);
      const out = rows.filter((r) => !gte || r.filled_at >= gte).sort(order);
      return { status: 200, body: out.slice(0, limit) };
    };
    return { db, asked };
  };
  const T1 = "2026-11-12T10:00:00.123+00:00";
  const T2 = "2026-11-12T11:00:00+00:00";

  it("counts each filled sale once, ETH or WETH on Ethereum or Base, and a sale in another coin with no dollars", async () => {
    const b = book([
      fill("0xa", T1, 10n ** 17n),
      fill("0xb", T1, 2n * 10n ** 17n, EVM_CHAINS.base.weth),
      fill("0xc", T2, 5_000_000n, "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48"),
    ]);
    const r = await readOrderBookFills(b.db, null);
    expect(b.asked[0]).toContain("status=eq.filled");
    expect(r.swaps.map((s) => s.leg)).toEqual([{ mint: "WETH", raw: 10n ** 17n }, { mint: "WETH", raw: 2n * 10n ** 17n }, null]);
    expect(r.cursor).toEqual({ at: T2, orders: ["0xc"] });
    const totals = await addUp(null, r.swaps, async () => 2000, new Set());
    expect(totals).toMatchObject({ swaps: 3, usd: 600, unpriced: 1 });
  });

  it("reads on from the cursor: a sale filled in the same millisecond as the last one read is counted, the last one is not", async () => {
    const b = book([fill("0xa", T1, 1n), fill("0xb", T1, 2n), fill("0xc", T1, 3n)]);
    const r = await readOrderBookFills(b.db, { at: T1, orders: ["0xa", "0xb"] });
    expect(r.swaps.map((s) => s.id)).toEqual(["0xc"]);
    expect(r.cursor).toEqual({ at: T1, orders: ["0xa", "0xb", "0xc"] });
    const again = await readOrderBookFills(b.db, r.cursor);
    expect(again.swaps).toEqual([]);
  });

  it("refuses to count when the order book cannot be read, so nothing is skipped", async () => {
    await expect(readOrderBookFills(async () => ({ status: 503, body: null }), null)).rejects.toThrow(/could not be read/);
    await expect(readOrderBookFills(undefined, null)).rejects.toThrow(/needs the database/);
  });

  // 2026-11-16: the book stored bids as order_type "offer" and could mark one filled, and a
  // listing bought by its own maker moves nothing. Either would pad the public figure.
  it("counts only a listing sold to someone else; an offer row or a self-fill is read past, never counted", async () => {
    const b = book([
      fill("0xa", T1, 10n ** 17n, ETH0, { order_type: "offer" }),
      fill("0xb", T1, 10n ** 17n, ETH0, { maker: "0xSAME", filled_by: "0xsame" }),
      fill("0xc", T1, 3n * 10n ** 17n),
      fill("0xd", T2, 10n ** 17n, ETH0, { order_type: null }),
      fill("0xe", T2, 10n ** 17n, ETH0, { maker: null }),
      fill("0xf", T2, 10n ** 17n, ETH0, { filled_by: "" }),
    ]);
    const r = await readOrderBookFills(b.db, null, { houseWallets: new Set() });
    expect(b.asked[0]).toContain("select=order_hash,price_wei,currency,filled_at,filled_by,maker,order_type&");
    expect(r.swaps.map((s) => s.id)).toEqual(["0xc"]);
    // The cursor still moves past every row read, so none is read again.
    expect(r.cursor).toEqual({ at: T2, orders: ["0xd", "0xe", "0xf"] });
    expect(await addUp(null, r.swaps, async () => 2000, new Set())).toMatchObject({ swaps: 1, usd: 600 });
  });

  it("a sale the house made counts in the one public figure AND in the bot totals", async () => {
    const HOUSE = "0x8ba1f109551bd432803012645ac136ddd64dba72";
    const b = book([
      fill("0xa", T1, 10n ** 17n, ETH0, { maker: "0x8BA1F109551BD432803012645AC136DDD64DBA72" }), // the house sold
      fill("0xb", T1, 2n * 10n ** 17n, ETH0, { filled_by: HOUSE }), // the house bought
      fill("0xc", T2, 3n * 10n ** 17n), // two outside wallets
    ]);
    const r = await readOrderBookFills(b.db, null, { houseWallets: new Set([HOUSE]) });
    expect(r.swaps.map((s) => [s.id, s.bot === true])).toEqual([["0xa", true], ["0xb", true], ["0xc", false]]);
    const totals = await addUp(null, r.swaps, async () => 2000, new Set());
    expect(totals).toMatchObject({ swaps: 3, usd: 1200, bot_swaps: 2, bot_usd: 600 });
  });

  it("reads the house wallets from the registry the site labels, and waits when it cannot", async () => {
    const { houseWallets } = await import("../src/lib/house/houseRegistry.js");
    expect([...readHouseWallets()]).toEqual(houseWallets());
    const one = JSON.stringify({ version: 1, note: "x", wallets: [{ address: "0x8ba1f109551bD432803012645Ac136ddd64DBA72" }] });
    expect([...readHouseWallets(() => one)]).toEqual(["0x8ba1f109551bd432803012645ac136ddd64dba72"]);
    expect(() => readHouseWallets(() => { throw new Error("ENOENT"); })).toThrow(/ENOENT/);
    expect(() => readHouseWallets(() => "{")).toThrow();
    // The source fails (and its cursor stays) rather than counting a house sale untagged:
    // the list is taken before a single row is read.
    const b = book([fill("0xa", T1, 1n)]);
    const unreadable = { get houseWallets() { throw new Error("registry unreadable"); } };
    await expect(readOrderBookFills(b.db, null, unreadable)).rejects.toThrow(/registry unreadable/);
    expect(b.asked).toEqual([]);
  });

  it("is handed the counter's own database by main", async () => {
    const db = fakeDb();
    let got = null;
    const readers = { "nft-orderbook": async (cursor, d) => ((got = d.db), reader([], {})()) };
    expect(await main({ env, fetchImpl: db.fetchImpl, deps: {}, sources: ["nft-orderbook"], readers, ...quiet })).toBe(0);
    expect(typeof got).toBe("function");
    expect(db.rows.get("nft-orderbook")).toMatchObject({ swaps: 0, usd: 0, version: 1 });
  });

  // 2026-11-14: with no sale yet the reader handed back a null cursor, Postgres refused the
  // first write, the row never existed, and the home page showed no volume at all.
  it("with no sale yet, the first run still writes its row, and the next run reads on from it", async () => {
    const db = fakeDb();
    const run = () => main({ env, fetchImpl: db.fetchImpl, deps: {}, sources: ["nft-orderbook"], ...quiet });
    expect(await run()).toBe(0);
    expect(db.rows.get("nft-orderbook")).toMatchObject({ swaps: 0, usd: 0, unpriced: 0, cursor: {}, version: 1, last_error: null });
    expect(await run()).toBe(0);
    expect(db.rows.get("nft-orderbook")).toMatchObject({ swaps: 0, cursor: {}, version: 2 });
  });

  it("the first sale after that is counted once", async () => {
    const db = fakeDb([], { orders: [fill("0xa", T1, 10n ** 17n)] });
    const quotes = async (url) => new Response(JSON.stringify(url.includes("coinbase") ? { data: { amount: "2000" } } : { ethereum: { usd: 2000 } }));
    const fetchImpl = async (url, init) => (new URL(String(url)).host === "db.test" ? db.fetchImpl(url, init) : quotes(String(url)));
    const run = () => main({ env, fetchImpl, deps: {}, sources: ["nft-orderbook"], ...quiet });
    expect(await run()).toBe(0);
    expect(await run()).toBe(0);
    expect(db.rows.get("nft-orderbook")).toMatchObject({ swaps: 1, usd: 200, cursor: { at: T1, orders: ["0xa"] }, version: 2 });
  });
});

// Robinhood's 381 swaps up to 2026-11-13 were counted with no dollars. They are priced once,
// in the write that saves the pair's WETH side, and never counted again.
describe("swaps counted with no dollars are priced once when their pair's WETH side is found", () => {
  const RH_PAIR = "0xfa04b2bbc847a322efaa3551bfc07b18f394c067";
  const DODO = "0x384b028739f8b2c5d187bca0bbe20bd04d72f00d";
  const WETH = EVM_CHAINS.robinhood.weth.toLowerCase();
  const FIRST = EVM_CHAINS.robinhood.factories[0].toLowerCase();
  const at = (n, i) => ({ ...FX.evmLogs[i], address: RH_PAIR, blockNumber: "0x" + n.toString(16), logIndex: "0x" + i.toString(16) });
  const OLD = [at(109_405_200, 0), at(110_000_000, 1)];
  const NEW = [at(113_000_005, 2)];
  const rh = () => {
    const ranges = [];
    const call = async (method, params) => {
      if (method === "eth_getBlockByNumber") return { number: "0x" + (113_000_010).toString(16), timestamp: "0x6a000000" };
      if (method === "eth_getLogs") {
        const from = Number(params[0].fromBlock);
        const to = Number(params[0].toBlock);
        ranges.push([from, to]);
        return [...OLD, ...NEW].filter((l) => Number(l.blockNumber) >= from && Number(l.blockNumber) <= to);
      }
      const { to, data } = params[0];
      if (data === "0x574f2ba3") return "0x" + (to.toLowerCase() === FIRST ? 1 : 0).toString(16).padStart(64, "0");
      if (data.startsWith("0x1e3dd18b")) return "0x" + RH_PAIR.slice(2).padStart(64, "0");
      if (data === "0x0dfe1681") return "0x" + WETH.slice(2).padStart(64, "0");
      if (data === "0xd21220a7") return "0x" + DODO.slice(2).padStart(64, "0");
      throw new Error(data);
    };
    return { call, ranges };
  };
  const savedCursor = { block: 113_000_000, pairs: [{ address: RH_PAIR, wethSide: null }] };

  it("reads the pair's old swaps from its birth to the cursor once, beside the new ones", async () => {
    const f = rh();
    const r = await readEvmChain(f.call, EVM_CHAINS.robinhood, savedCursor);
    expect(f.ranges[0][0]).toBe(EVM_CHAINS.robinhood.startBlock);
    expect(r.repriced.map((s) => s.id)).toEqual(OLD.map((l) => `${l.transactionHash}:${l.logIndex}`));
    expect(r.repriced.every((s) => s.leg?.mint === "WETH" && s.leg.raw > 0n)).toBe(true);
    expect(r.swaps.map((s) => s.id)).toEqual(NEW.map((l) => `${l.transactionHash}:${l.logIndex}`));
    // The saved pair now names its coins, so the next run reprices nothing.
    const again = await readEvmChain(rh().call, EVM_CHAINS.robinhood, r.cursor);
    expect(again.repriced).toBeUndefined();
  });

  it("adds their dollars and takes them off the unpriced count, without counting them as new swaps", async () => {
    const row = { swaps: 381, usd: 0, unpriced: 381, bot_swaps: 0, bot_usd: 0 };
    const repriced = [{ leg: { mint: "WETH", raw: 10n ** 17n }, payer: "x" }, { leg: { mint: "WETH", raw: 2n * 10n ** 17n }, payer: "x" }];
    const totals = await addUp(row, [{ leg: { mint: "WETH", raw: 10n ** 16n }, payer: "y" }], async () => 2000, new Set(), repriced);
    expect(totals).toEqual({ swaps: 382, usd: 620, unpriced: 379, bot_swaps: 0, bot_usd: 0 });
    await expect(addUp({ ...row, unpriced: 1 }, [], async () => 2000, new Set(), repriced)).rejects.toThrow(/only 1 were counted with no dollars/);
  });

  it("writes the repriced dollars in the same write as the cursor that ends the repricing", async () => {
    const db = fakeDb([{ source: "robinhood", swaps: 2, usd: 0, unpriced: 2, bot_swaps: 0, bot_usd: 0, cursor: savedCursor, version: 7 }]);
    const deps = { evm: () => rh().call };
    const quotes = async (url) => new Response(JSON.stringify(url.includes("coinbase") ? { data: { amount: "2000" } } : { ethereum: { usd: 2000 } }));
    const fetchImpl = async (url, init) => (new URL(String(url)).host === "db.test" ? db.fetchImpl(url, init) : quotes(String(url)));
    expect(await main({ env, fetchImpl, deps, sources: ["robinhood"], ...quiet })).toBe(0);
    const written = db.rows.get("robinhood");
    expect(written).toMatchObject({ swaps: 3, unpriced: 0, version: 8 });
    expect(written.usd).toBeGreaterThan(0);
    expect(written.cursor.pairs[0]).toMatchObject({ address: RH_PAIR, wethSide: 0, tokens: [WETH, DODO] });
  });
});

// Island answer forty-two: the brick's count of trades since a wallet's shares went in reads a
// row for each swap in our pools (venue_pool_swaps, migration 034), kept by this counter.
describe("the brick's count: each swap in our pools kept, with its pool and time, before the cursor moves", () => {
  const P = SOL_BAYLA.address;
  const T_DEPOSIT = FX.poolDeposit.blockTime;
  const T_SWAP = FX.poolSolIn.blockTime;
  const sigs = [
    { signature: "a", err: null, blockTime: T_DEPOSIT },
    { signature: "b", err: null, blockTime: T_SWAP },
    { signature: "c", err: { InstructionError: [0, "x"] }, blockTime: T_SWAP + 5 },
  ];
  const txs = { a: FX.poolDeposit, b: FX.poolSolIn };
  const lookups = (f, sig) => f.calls.filter(([m, p]) => m === "getTransaction" && p[0] === sig);

  it("each swap carries its pool and the chain's time of it", async () => {
    const got = await readSolanaPools(fakeSolana(sigs, txs).call, {});
    expect(got.swaps).toEqual([expect.objectContaining({ id: "b", pool: P, at: T_SWAP })]);
  });

  it("a pool read from its first transaction is marked from 0, through its entry", async () => {
    const got = await readSolanaPools(fakeSolana(sigs, txs).call, {});
    expect(got.cursor.kept).toEqual({ [P]: { from: 0, at: "c" } });
  });

  it("a later run keeps the mark's start and moves it to the new entry, with no extra read", async () => {
    const f = fakeSolana([...sigs, { signature: "d", err: null, blockTime: T_SWAP + 9 }], { ...txs, d: FX.poolSolIn });
    const got = await readSolanaPools(f.call, { [P]: "c", kept: { [P]: { from: 0, at: "c" } } });
    expect(got.cursor.kept).toEqual({ [P]: { from: 0, at: "d" } });
    expect(lookups(f, "c")).toEqual([]);
  });

  it("an entry that moved on without its mark (a counter before 034) is marked again from its entry's own time", async () => {
    for (const cursor of [{ [P]: "a" }, { [P]: "a", kept: { [P]: { from: 0, at: "x" } } }]) {
      const f = fakeSolana(sigs, txs);
      const got = await readSolanaPools(f.call, cursor);
      expect(got.cursor.kept).toEqual({ [P]: { from: T_DEPOSIT, at: "c" } });
      expect(lookups(f, "a")).toHaveLength(1);
    }
  });

  it("an entry's transaction the node did not give at once is asked again for its time", async () => {
    const f = fakeSolana(sigs, txs);
    const got = await readSolanaPools(slipping(f.call, "a", 2), { [P]: "a" }, { wait: async () => {} });
    expect(got.cursor.kept).toEqual({ [P]: { from: T_DEPOSIT, at: "c" } });
    expect(lookups(f, "a")).toHaveLength(1);
  });

  it(`marks at most ${MARKS_PER_RUN} pools again a run: the rest wait, unmarked, for the next`, async () => {
    for (const cursor of [{ [P]: "a" }, { [P]: "a", kept: { [P]: { from: 0, at: "x" } } }]) {
      const f = fakeSolana(sigs, txs);
      const got = await readSolanaPools(f.call, cursor, { marksPerRun: 0 });
      expect(got.swaps).toHaveLength(1);
      expect(got.cursor.kept).toEqual({});
      expect(lookups(f, "a")).toEqual([]);
    }
  });

  it("a swap with no time is not kept, and its pool is not marked this run", async () => {
    const timeless = sigs.map((s) => (s.signature === "b" ? { ...s, blockTime: null } : s));
    const got = await readSolanaPools(fakeSolana(timeless, { ...txs, b: { ...FX.poolSolIn, blockTime: null } }).call, {});
    expect(got.swaps).toEqual([expect.objectContaining({ id: "b", at: null })]);
    expect(got.cursor.kept).toEqual({});
  });

  it("a mark of any other shape is not trusted", () => {
    const kept = { A: { from: -1, at: "s" }, B: { from: 1.5, at: "s" }, C: { from: 0, at: "" }, D: { from: "0", at: "s" }, E: { from: 3, at: "s" }, F: null };
    expect(keptMarks({ kept })).toEqual({ E: { from: 3, at: "s" } });
    expect(keptMarks({ kept: [] })).toEqual({});
    expect(keptMarks({})).toEqual({});
  });

  // The counter's whole run, through its own reader, with SOL at $100.
  const priced = (db) =>
    vi.fn(async (url, init) => {
      const host = new URL(String(url)).host;
      if (host === "api.coinbase.com") return new Response(JSON.stringify({ data: { amount: "100" } }));
      if (host === "api.coingecko.com") return new Response(JSON.stringify({ solana: { usd: 100 } }));
      return db.fetchImpl(url, init);
    });
  const run = (db, extra = {}) => main({ env, fetchImpl: priced(db), deps: { solana: fakeSolana(sigs, txs).call }, sources: ["solana-pools"], ...quiet, ...extra });
  const counted = (cursor, version = 3) => ({ source: "solana-pools", swaps: 0, usd: 0, unpriced: 0, bot_swaps: 0, bot_usd: 0, cursor, version });

  it("keeps a row for the swap before the volume row is written, and that row carries the pool's mark", async () => {
    const db = fakeDb();
    expect(await run(db)).toBe(0);
    expect([...db.kept.values()]).toEqual([{ pool: P, signature: "b", block_time: T_SWAP }]);
    expect(db.writes.map((w) => w.url.split("?")[0])).toEqual(["/rest/v1/venue_pool_swaps", "/rest/v1/venue_volume"]);
    expect(db.rows.get("solana-pools")).toMatchObject({ swaps: 1, usd: 1, cursor: { [P]: "c", kept: { [P]: { from: 0, at: "c" } } } });
  });

  it("asks the database to keep each pool and signature once, however many runs read it", async () => {
    const db = fakeDb();
    await run(db);
    const keep = db.writes.find((w) => w.url.startsWith("/rest/v1/venue_pool_swaps"));
    expect(keep.url).toContain("on_conflict=pool,signature");
    expect(keep.prefer).toBe("resolution=ignore-duplicates,return=minimal");
  });

  it("a swap that cannot be kept stops the source: its cursor does not move past it", async () => {
    const db = fakeDb([counted({ [P]: "a", kept: { [P]: { from: T_DEPOSIT, at: "a" } } })], { keepStatus: 500 });
    expect(await run(db)).toBe(1);
    expect(db.rows.get("solana-pools")).toMatchObject({ swaps: 0, version: 3, cursor: { [P]: "a" } });
    expect(db.rows.get("solana-pools").last_error).toMatch(/could not be kept/);
  });

  it("a swap with no time is counted in the volume but not kept, and does not stop the count", async () => {
    const timeless = sigs.map((s) => (s.signature === "b" ? { ...s, blockTime: null } : s));
    const db = fakeDb();
    const solana = fakeSolana(timeless, { ...txs, b: { ...FX.poolSolIn, blockTime: null } }).call;
    expect(await main({ env, fetchImpl: priced(db), deps: { solana }, sources: ["solana-pools"], ...quiet })).toBe(0);
    expect(db.rows.get("solana-pools")).toMatchObject({ swaps: 1, cursor: { [P]: "c", kept: {} } });
    expect(db.kept.size).toBe(0);
  });

  it("before migration 034 the volume counts as always, and the cursor it writes carries no marks", async () => {
    const db = fakeDb([counted({ [P]: "a", kept: { [P]: { from: 0, at: "a" } } })], { swapsTable: false });
    const logs = [];
    expect(await run(db, { log: (m) => logs.push(m) })).toBe(0);
    expect(db.rows.get("solana-pools")).toMatchObject({ swaps: 1, version: 4, cursor: { [P]: "c", kept: {} } });
    expect(logs.join(" ")).toMatch(/migration 034/);
  });

  it("with no swap to keep, the table is still asked for, so a mark never outlives it", async () => {
    const quietPool = { [P]: "c", kept: { [P]: { from: 0, at: "c" } } };
    const gone = fakeDb([counted(quietPool)], { swapsTable: false });
    expect(await run(gone)).toBe(0);
    expect(gone.rows.get("solana-pools").cursor.kept).toEqual({});
    const there = fakeDb([counted(quietPool)]);
    expect(await run(there)).toBe(0);
    expect(there.rows.get("solana-pools").cursor.kept).toEqual({ [P]: { from: 0, at: "c" } });
  });

  it("the dry run keeps nothing", async () => {
    const db = fakeDb();
    expect(await main({ dryRun: true, fetchImpl: priced(db), deps: { solana: fakeSolana(sigs, txs).call }, sources: ["solana-pools"], ...quiet })).toBe(0);
    expect(db.fetchImpl).not.toHaveBeenCalled();
  });
});

describe("the backfill: every swap of a pool's life kept, then its mark moved to 0", () => {
  const P = SOL_BAYLA.address;
  const T_SWAP = FX.poolSolIn.blockTime;
  const sigs = [
    { signature: "a", err: null, blockTime: FX.poolDeposit.blockTime },
    { signature: "b", err: null, blockTime: T_SWAP },
    { signature: "c", err: { InstructionError: [0, "x"] }, blockTime: T_SWAP + 5 },
  ];
  const txs = { a: FX.poolDeposit, b: FX.poolSolIn };
  const OTHER = base58(Buffer.alloc(32, 7));
  const row = (cursor, version = 7, swaps = 40) => ({ source: "solana-pools", swaps, usd: 123.45, unpriced: 2, bot_swaps: 3, bot_usd: 9, cursor, version, counted_to: "2026-12-09T00:00:00.000Z" });
  const fill = (db, call = fakeSolana(sigs, txs).call, fetchImpl = db.fetchImpl) => backfillPool({ call, db: postgrest(env, fetchImpl), pool: SOL_BAYLA, log: () => {} });

  it("keeps the pool's swaps, then moves only its mark, at the version it read", async () => {
    const db = fakeDb([row({ [P]: "c", [OTHER]: "z", kept: { [P]: { from: T_SWAP, at: "c" }, [OTHER]: { from: 5, at: "z" } } })]);
    expect(await fill(db)).toBe("whole");
    expect([...db.kept.values()]).toEqual([{ pool: P, signature: "b", block_time: T_SWAP }]);
    expect(db.rows.get("solana-pools")).toEqual(row({ [P]: "c", [OTHER]: "z", kept: { [P]: { from: 0, at: "c" }, [OTHER]: { from: 5, at: "z" } } }, 8));
  });

  it("a pool the counter has not marked, or whose entry moved without its mark, is left for later, and nothing is written", async () => {
    for (const cursor of [{ [P]: "c" }, { [P]: "c", kept: { [P]: { from: 0, at: "b" } } }]) {
      const db = fakeDb([row(cursor)]);
      expect(await fill(db)).toBe("later");
      expect(db.writes).toEqual([]);
    }
  });

  it("a pool with no transaction since the counter marked it is whole: the history holds the counter's entry", async () => {
    const db = fakeDb([row({ [P]: "c", kept: { [P]: { from: T_SWAP + 5, at: "c" } } })]);
    expect(await fill(db)).toBe("whole");
    expect([...db.kept.values()]).toEqual([{ pool: P, signature: "b", block_time: T_SWAP }]);
    expect(db.rows.get("solana-pools")).toEqual(row({ [P]: "c", kept: { [P]: { from: 0, at: "c" } } }, 8));
  });

  it("a history that holds neither the counter's entry nor a second past its mark keeps its rows and leaves the mark", async () => {
    // The counter read "d" in the same second as "c", and this node does not list it yet.
    const cursor = { [P]: "d", kept: { [P]: { from: T_SWAP + 5, at: "d" } } };
    const db = fakeDb([row(cursor)]);
    const logs = [];
    const got = await backfillPool({ call: fakeSolana(sigs, txs).call, db: postgrest(env, db.fetchImpl), pool: SOL_BAYLA, log: (m) => logs.push(m) });
    expect(got).toBe("later");
    expect(logs).toEqual([`${P}: 1 swaps kept; the history read does not reach the counter's mark yet`]);
    expect(db.kept.size).toBe(1);
    expect(db.rows.get("solana-pools")).toEqual(row(cursor));
  });

  it("a history a second past the mark's time is enough, though this node does not list the counter's entry yet", async () => {
    const db = fakeDb([row({ [P]: "d", kept: { [P]: { from: T_SWAP, at: "d" } } })]);
    expect(await fill(db)).toBe("whole");
    expect(db.rows.get("solana-pools")).toEqual(row({ [P]: "d", kept: { [P]: { from: 0, at: "d" } } }, 8));
  });

  it("an entry the counter moved past this read, in the mark's own second, is left as the counter wrote it", async () => {
    const db = fakeDb([row({ [P]: "c", kept: { [P]: { from: T_SWAP + 5, at: "c" } } })]);
    const f = fakeSolana(sigs, txs);
    const moved = { [P]: "d", kept: { [P]: { from: T_SWAP + 5, at: "d" } } };
    const call = async (m, p) => {
      if (m === "getTransaction" && p[0] === "b") db.rows.get("solana-pools").cursor = moved;
      return f.call(m, p);
    };
    expect(await fill(db, call)).toBe("later");
    expect(db.rows.get("solana-pools").cursor).toEqual(moved);
    expect(db.kept.size).toBe(1);
  });

  it("a transaction the node did not give is asked again, for longer than a count waits, and the pool's read goes on", async () => {
    const db = fakeDb([row({ [P]: "c", kept: { [P]: { from: T_SWAP, at: "c" } } })]);
    const waits = [];
    const call = slipping(fakeSolana(sigs, txs).call, "b", 4);
    const got = await backfillPool({ call, db: postgrest(env, db.fetchImpl), pool: SOL_BAYLA, log: () => {}, wait: async (ms) => waits.push(ms) });
    expect(got).toBe("whole");
    expect(waits).toEqual([5000, 10000, 15000, 20000]);
    expect(db.kept.size).toBe(1);
  });

  it("a transaction still not given after five asks stops that pool's read, and nothing is written", async () => {
    const db = fakeDb([row({ [P]: "c", kept: { [P]: { from: T_SWAP, at: "c" } } })]);
    const call = slipping(fakeSolana(sigs, txs).call, "b", 5);
    const got = backfillPool({ call, db: postgrest(env, db.fetchImpl), pool: SOL_BAYLA, log: () => {}, wait: async () => {} });
    await expect(got).rejects.toThrow(/transaction b did not come back, asked 5 times/);
    expect(db.writes).toEqual([]);
  });

  it("a mark that moved while the history was read is left as the counter wrote it", async () => {
    const db = fakeDb([row({ [P]: "c", kept: { [P]: { from: T_SWAP, at: "c" } } })]);
    const f = fakeSolana(sigs, txs);
    const moved = { [P]: "d", kept: { [P]: { from: T_SWAP + 2, at: "d" } } };
    const call = async (m, p) => {
      if (m === "getTransaction" && p[0] === "b") db.rows.get("solana-pools").cursor = moved;
      return f.call(m, p);
    };
    expect(await fill(db, call)).toBe("later");
    expect(db.rows.get("solana-pools").cursor).toEqual(moved);
    expect(db.kept.size).toBe(1);
  });

  it("a count that writes first: the row is read again and the mark written at its new version, its count kept", async () => {
    const db = fakeDb([row({ [P]: "c", kept: { [P]: { from: T_SWAP, at: "c" } } })]);
    let raced = false;
    const fetchImpl = vi.fn(async (url, init = {}) => {
      if (!raced && init.method === "PATCH") {
        raced = true;
        Object.assign(db.rows.get("solana-pools"), { version: 8, swaps: 41 });
      }
      return db.fetchImpl(url, init);
    });
    expect(await fill(db, undefined, fetchImpl)).toBe("whole");
    expect(db.rows.get("solana-pools")).toMatchObject({ swaps: 41, version: 9, cursor: { kept: { [P]: { from: 0, at: "c" } } } });
  });

  it("the dry run reads every swap and writes nothing; a real run is red while any pool is not whole", async () => {
    const db = fakeDb([row({ [P]: "c" })]);
    const logs = [];
    const call = fakeSolana(sigs, txs).call;
    expect(await backfillMain({ env: {}, fetchImpl: db.fetchImpl, call, argv: ["--dry-run"], log: (m) => logs.push(m), error: () => {} })).toBe(0);
    expect(logs).toEqual([`${P}: 1 swaps`]);
    expect(db.fetchImpl).not.toHaveBeenCalled();
    expect(await backfillMain({ env: {}, fetchImpl: db.fetchImpl, call, argv: [], ...quiet })).toBe(1);
    expect(await backfillMain({ env, fetchImpl: db.fetchImpl, call, argv: [], ...quiet })).toBe(1);
    db.rows.get("solana-pools").cursor = { [P]: "c", kept: { [P]: { from: T_SWAP, at: "c" } } };
    expect(await backfillMain({ env, fetchImpl: db.fetchImpl, call, argv: ["--pool", P], ...quiet })).toBe(0);
    expect(await backfillMain({ env, fetchImpl: db.fetchImpl, call, argv: ["--pool", OTHER], ...quiet })).toBe(1);
  });
});
