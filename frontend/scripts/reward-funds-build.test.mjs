// @vitest-environment node
// One month built end to end from made-up records, funds and prices: every list proves every
// wallet, never pays more than the fund holds, and a month cannot be built twice. The LP fund
// has no lists since 2026-12-10: range-pool reward rounds pay it (lp-reward-round.mjs).
import { Keypair } from "@solana/web3.js";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildMonth, canClaim, lastMonth, readFund, rebuildFrom } from "./reward-funds-build.mjs";
import { LP_FUND_PAID_BY } from "../src/lib/rewardFunds/allocate.js";
import { FUNDS, LADDER_POOLS, NATIVE_MINT, RULES, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, USDC_MINT } from "../src/lib/rewardFunds/constants.js";
import { verifyClaim } from "../src/lib/rewardFunds/merkle.js";

const [BAYLA, BOBO] = LADDER_POOLS;
// Real keypairs: random bytes are off the curve half the time, and an off-curve key cannot claim.
const W = (i) => Keypair.fromSeed(createHash("sha256").update(`w${i}`).digest()).publicKey.toBase58();
const H = (h) => new Date(Date.UTC(2026, 11, 1, h)).toISOString();
const empty = { lastPeriod: null, pending: null, carry: { stakers: {}, lps: {} } };

function month() {
  const rows = [];
  for (let h = 0; h < 10; h++) {
    rows.push({ hour: H(h), kind: "ladder", pool: BAYLA.pool, mints: [BAYLA.mint], holders: { [W(1)]: "300", [W(2)]: "100", [W(9)]: "1" } });
    rows.push({ hour: H(h), kind: "ladder", pool: BOBO.pool, mints: [BOBO.mint], holders: {} });
    rows.push({ hour: H(h), kind: "cpswap", pool: "PoolA", mints: [NATIVE_MINT, BOBO.mint], holders: { [W(3)]: "10" }, fees: [String(h * 1e9), "0"], rates: { protocol: "120000", fund: "0" }, decimals: [9, 6] });
  }
  return rows;
}
const funds = () => ({
  stakers: [
    { mint: USDC_MINT, raw: 100_000_000n, decimals: 6, tokenProgram: TOKEN_PROGRAM }, // $100
    { mint: BAYLA.mint, raw: 500_000_000n, decimals: 6, tokenProgram: TOKEN_2022_PROGRAM },
    { mint: BOBO.mint, raw: 7n, decimals: 6, tokenProgram: TOKEN_PROGRAM }, // nobody staked BOBO
  ],
});
const prices = { [USDC_MINT]: 1, [NATIVE_MINT]: 100, [BOBO.mint]: 0.001, [BAYLA.mint]: 0.01 };

describe("one month", () => {
  it("pays every coin by its rule and proves every wallet", async () => {
    const files = await buildMonth({ period: "2026-12", rows: month(), funds: funds(), prices, ledger: empty, builtAt: "x" });
    const m = files["2026-12/manifest.json"];
    const coin = (fund, mint) => m.funds[fund].coins.find((c) => c.mint === mint);
    expect(m.funds.stakers.vault).toBe(FUNDS.stakers.address);

    const usdc = coin("stakers", USDC_MINT);
    expect(usdc.route).toBe("claim");
    const list = files[usdc.list];
    expect(list.root).toBe(usdc.root);
    // 3000 : 1000 : 10 weight-hours of $100; W(9)'s share is under $1 and waits.
    expect(Object.fromEntries(list.claims.map((c) => [c.claimant, c.amount]))).toEqual({ [W(1)]: "74812967", [W(2)]: "24937655" });
    for (const c of list.claims) expect(await verifyClaim(list.root, c.claimant, c.amount, c.proof)).toBe(true);
    expect(BigInt(usdc.amount) <= 100_000_000n).toBe(true);
    expect(files["ledger.json"].carry.stakers[USDC_MINT]).toEqual({ [W(9)]: "249376" });

    expect(coin("stakers", BAYLA.mint)).toMatchObject({ route: "ladder", amount: "500000000" });
    expect(coin("stakers", BOBO.mint).route).toBe("wait");

    // The LP fund: no coins, no lists, and the manifest says what pays it instead.
    expect(m.funds.lps).toEqual({ vault: FUNDS.lps.address, vaultIndex: 2, coins: [], paidBy: LP_FUND_PAID_BY });
    expect(Object.keys(files).filter((f) => f.includes("/lps-"))).toEqual([]);
    expect(files["ledger.json"]).toMatchObject({ lastPeriod: "2026-12", pending: "2026-12" });
    expect(() => JSON.stringify(files)).not.toThrow();
  });

  it("a coin worth under the list minimum waits, whole", async () => {
    const f = funds();
    f.stakers[0].raw = BigInt(RULES.minListUsd * 1e6 - 1);
    const files = await buildMonth({ period: "2026-12", rows: month(), funds: f, prices, ledger: empty });
    expect(files["2026-12/manifest.json"].funds.stakers.coins[0]).toMatchObject({ route: "wait", amount: "0" });
  });

  it("keeps last month's set-aside apart, and pays it once it reaches $1", async () => {
    const ledger = { lastPeriod: "2026-11", pending: null, carry: { stakers: { [USDC_MINT]: { [W(9)]: "900000" } }, lps: {} } };
    const f = funds();
    f.stakers[0].raw += 900_000n;
    const files = await buildMonth({ period: "2026-12", rows: month(), funds: f, prices, ledger });
    const list = files[files["2026-12/manifest.json"].funds.stakers.coins[0].list];
    expect(list.claims.find((c) => c.claimant === W(9)).amount).toBe(String(900_000 + 249_376));
    expect(files["ledger.json"].carry.stakers[USDC_MINT]).toBeUndefined();
  });

  it("refuses a month already built and not paid, an earlier month, and a set-aside the fund no longer holds", async () => {
    await expect(buildMonth({ period: "2027-01", rows: month(), funds: funds(), prices, ledger: { ...empty, lastPeriod: "2026-12", pending: "2026-12" } })).rejects.toThrow(/not yet marked paid/);
    await expect(buildMonth({ period: "2026-11", rows: month(), funds: funds(), prices, ledger: { ...empty, lastPeriod: "2026-12" } })).rejects.toThrow(/not after/);
    const ledger = { lastPeriod: null, pending: null, carry: { stakers: { DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: { [W(1)]: "5" } }, lps: {} } };
    await expect(buildMonth({ period: "2026-12", rows: month(), funds: funds(), prices, ledger })).rejects.toThrow(/holds none/);
    const owed = { lastPeriod: "2026-11", pending: null, carry: { stakers: {}, lps: { [NATIVE_MINT]: { [W(3)]: "5" } } } };
    await expect(buildMonth({ period: "2026-12", rows: month(), funds: funds(), prices, ledger: owed })).rejects.toThrow(/LP-fund coins/);
  });

  it("rebuilds only the month waiting, and only before any list exists", async () => {
    const files = await buildMonth({ period: "2026-12", rows: month(), funds: funds(), prices, ledger: empty });
    const ledger = files["ledger.json"];
    const m = files["2026-12/manifest.json"];
    expect(rebuildFrom(ledger, "2026-12", m)).toEqual({ lastPeriod: null, pending: null, carry: empty.carry });
    expect(() => rebuildFrom(ledger, "2026-11", m)).toThrow(/only the month waiting/);
    m.funds.stakers.coins[0].distributor = "SomeList";
    expect(() => rebuildFrom(ledger, "2026-12", m)).toThrow(/cannot be rebuilt/);
  });
});

describe("helpers", () => {
  it("only an ordinary wallet can claim; a vault cannot", () => {
    expect(canClaim(W(1))).toBe(true);
    expect(canClaim(FUNDS.stakers.address)).toBe(false);
    expect(canClaim("not an address")).toBe(false);
  });
  it("last month", () => {
    expect(lastMonth(Date.UTC(2027, 0, 3))).toBe("2026-12");
    expect(lastMonth(Date.UTC(2026, 11, 31))).toBe("2026-11");
  });
  it("reads a fund: SOL less the rent it keeps, wrapped SOL added, Token-2022 marked", async () => {
    const tokenAcct = (mint, amount, decimals) => ({ account: { data: { parsed: { info: { mint, state: "initialized", tokenAmount: { amount, decimals } } } } } });
    const call = async (method, params) => {
      if (method === "getBalance") return { value: Number(RULES.solReserveLamports) + 1_000 };
      if (params[1].programId === TOKEN_PROGRAM) return { value: [tokenAcct(NATIVE_MINT, "50", 9), tokenAcct(USDC_MINT, "7", 6)] };
      return { value: [tokenAcct(BAYLA.mint, "9", 6)] };
    };
    const coins = await readFund(call, FUNDS.stakers.address);
    expect(coins).toEqual([
      { mint: NATIVE_MINT, raw: 1_050n, decimals: 9, tokenProgram: TOKEN_PROGRAM },
      { mint: USDC_MINT, raw: 7n, decimals: 6, tokenProgram: TOKEN_PROGRAM },
      { mint: BAYLA.mint, raw: 9n, decimals: 6, tokenProgram: TOKEN_2022_PROGRAM },
    ]);
  });
});
