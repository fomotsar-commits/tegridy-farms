// @vitest-environment node
// The hourly recorder's decoders, held against real mainnet accounts
// (reward-funds-chain.fixtures.json, read 2026-12-09) and against facts read separately
// from the chain: each coin's decimals from its own mint, each vault's coin from the vault.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CP_POOL_SIZE,
  LADDER_POSITION_SIZE,
  RANGE_POOL_SIZE,
  RANGE_POSITION_SIZE,
  TAGS,
  decodeCpConfig,
  decodeCpPool,
  decodeLadderPosition,
  decodeRangeConfig,
  decodeRangePool,
  decodeRangePosition,
  hourOf,
  inRange,
  readHour,
} from "./reward-funds-chain.mjs";
import { decodeMultisig } from "./squads-vault-tx.mjs";
import { decodeLadderPool } from "../reward-funds-payout.mjs";
import { BAYLA_REWARD_VAULT, LADDER_POOLS, LADDER_PROGRAM, RANGE_PROGRAM, CP_SWAP_PROGRAM, TREASURY_VAULT } from "../../src/lib/rewardFunds/constants.js";

const F = JSON.parse(readFileSync(new URL("./reward-funds-chain.fixtures.json", import.meta.url), "utf-8"));
const data = (name) => Buffer.from(F.accounts[name].data, "base64");
const anchorTag = (s) => createHash("sha256").update(s).digest().subarray(0, 8).toString("hex");
const BAYLA = LADDER_POOLS[0];

describe("account tags", () => {
  it("are Anchor's sha256 tags", () => {
    expect(TAGS.ladderPosition).toBe(anchorTag("account:Position"));
    expect(TAGS.ladderPool).toBe(anchorTag("account:Pool"));
    expect(TAGS.poolState).toBe(anchorTag("account:PoolState"));
    expect(TAGS.cpAmmConfig).toBe(anchorTag("account:AmmConfig"));
    expect(TAGS.rangePosition).toBe(anchorTag("account:PersonalPositionState"));
  });
});

describe("staking accounts", () => {
  it("reads a real position", () => {
    const b = data("ladderPosition");
    expect(F.accounts.ladderPosition.owner).toBe(LADDER_PROGRAM);
    expect(b.length).toBe(LADDER_POSITION_SIZE);
    const p = decodeLadderPosition(b);
    expect(p.pool).toBe(BAYLA.pool);
    expect(p.amount > 0n).toBe(true);
    // weight = amount x boost, and every boost is between 1x and 4x.
    expect(p.weight >= p.amount && p.weight <= p.amount * 4n).toBe(true);
  });
  it("reads the BAYLA staking pool", () => {
    const p = decodeLadderPool(data("ladderPool"));
    expect(p.mint).toBe(BAYLA.mint);
    expect(p.authority).toBe(TREASURY_VAULT);
    expect(p.rewardVault).toBe(BAYLA_REWARD_VAULT);
    expect(p.paid <= p.emitted).toBe(true);
    expect(p.lastUpdate <= p.periodFinish).toBe(true);
  });
  it("refuses an account that is not a position", () => {
    expect(() => decodeLadderPosition(data("ladderPool"))).toThrow();
    const wrongTag = Buffer.from(data("ladderPosition"));
    wrongTag[0] ^= 1;
    expect(() => decodeLadderPosition(wrongTag)).toThrow(/not a staking position/);
  });
});

describe("standard pool accounts", () => {
  it("reads a real pool, matching its mints and vaults", () => {
    const b = data("cpPool");
    expect(F.accounts.cpPool.owner).toBe(CP_SWAP_PROGRAM);
    expect(b.length).toBe(CP_POOL_SIZE);
    const p = decodeCpPool(F.accounts.cpPool.address, b);
    expect(p.ammConfig).toBe(F.accounts.cpConfig.address);
    expect(p.lpMint).toBe(F.facts.cpPool.lpMint);
    expect(F.facts.cpPool.lpMintIsMint).toBe(true);
    expect(p.mints).toEqual(F.facts.cpPool.mints);
    expect(p.mints[0]).toBe(F.facts.cpPool.vault0Mint);
    expect(p.decimals).toEqual(F.facts.cpPool.decimals);
    // lp_supply in the pool and the LP mint's own supply move together.
    expect(p.lpSupply > 0n).toBe(true);
    expect(p.protocolFees.every((x) => x >= 0n)).toBe(true);
  });
  it("reads its fee config", () => {
    const c = decodeCpConfig(F.accounts.cpConfig.address, data("cpConfig"));
    expect(c.protocol > 0n && c.protocol < 1_000_000n).toBe(true);
    expect(c.protocol + c.fund < 1_000_000n).toBe(true);
  });
});

describe("range pool accounts", () => {
  it("reads a real pool, matching its mints and vault", () => {
    const b = data("rangePool");
    expect(F.accounts.rangePool.owner).toBe(RANGE_PROGRAM);
    expect(b.length).toBe(RANGE_POOL_SIZE);
    const p = decodeRangePool(F.accounts.rangePool.address, b);
    expect(p.ammConfig).toBe(F.accounts.rangeConfig.address);
    expect(p.mints).toEqual(F.facts.rangePool.mints);
    expect(p.mints[0]).toBe(F.facts.rangePool.vault0Mint);
    expect(p.decimals).toEqual(F.facts.rangePool.decimals);
  });
  it("reads its fee config", () => {
    const c = decodeRangeConfig(F.accounts.rangeConfig.address, data("rangeConfig"));
    expect(c.protocol > 0n && c.protocol < 1_000_000n).toBe(true);
    expect(c.protocol + c.fund < 1_000_000n).toBe(true);
  });
  it("reads a real position: its NFT is a one-of-one", () => {
    const b = data("rangePosition");
    expect(b.length).toBe(RANGE_POSITION_SIZE);
    const p = decodeRangePosition(b);
    expect(p.pool).toBe(F.accounts.rangePool.address);
    expect(p.nftMint).toBe(F.facts.rangePosition.nftMint);
    expect(F.facts.rangePosition.nftSupply).toBe("1");
    expect(F.facts.rangePosition.nftDecimals).toBe(0);
    expect(p.tickLower < p.tickUpper).toBe(true);
  });
  it("counts a position only while the price is inside it", () => {
    const p = { liquidity: 5n, tickLower: -10, tickUpper: 10 };
    expect(inRange(p, -10)).toBe(true);
    expect(inRange(p, 9)).toBe(true);
    expect(inRange(p, 10)).toBe(false);
    expect(inRange(p, -11)).toBe(false);
    expect(inRange({ ...p, liquidity: 0n }, 0)).toBe(false);
  });
});

describe("the team multisig", () => {
  it("is two of two with a 48 h lock", () => {
    const m = decodeMultisig(data("multisig"));
    expect(m.threshold).toBe(2);
    expect(m.timeLock).toBe(172_800);
    expect(m.members.length).toBe(2);
    expect(m.transactionIndex > 0).toBe(true);
  });
});

describe("one hour's rows", () => {
  it("floors to the hour", () => {
    expect(hourOf(Date.UTC(2026, 11, 9, 13, 59, 59))).toBe("2026-12-09T13:00:00.000Z");
  });

  // A chain that answers from the fixtures: one position in each staking pool's read, the one
  // standard pool with two LP holders, the one range pool with its one position.
  function fakeChain() {
    const asGpa = (name) => [{ pubkey: F.accounts[name].address, account: { data: [F.accounts[name].data, "base64"] } }];
    const slice = (owner, amount) => {
      const b = Buffer.alloc(40);
      decodeKey(owner).copy(b, 0);
      b.writeBigUInt64LE(amount, 32);
      return { pubkey: "x", account: { data: [b.toString("base64"), "base64"] } };
    };
    const lpHolders = [slice("DJzJnSdybNQEBmrKJC17zJ4RJ7rHbXoznyrxwrhwDHqk", 7n), slice("9bxWHLtNnfXDU6c6yeGfrgrBwh2jWxFe8tpLpVUqBsMk", 3n), slice("9bxWHLtNnfXDU6c6yeGfrgrBwh2jWxFe8tpLpVUqBsMk", 2n), slice("DJzJnSdybNQEBmrKJC17zJ4RJ7rHbXoznyrxwrhwDHqk", 0n)];
    const nftHolder = slice("GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd", 1n);
    return async (method, params) => {
      if (method === "getProgramAccounts") {
        const [program, opts] = params;
        if (program === LADDER_PROGRAM) return asGpa("ladderPosition");
        if (program === CP_SWAP_PROGRAM) return asGpa("cpPool");
        if (program === RANGE_PROGRAM && opts.filters[0].dataSize === RANGE_POOL_SIZE) return asGpa("rangePool");
        if (program === RANGE_PROGRAM) return asGpa("rangePosition");
        if (opts.filters.some((f) => f.memcmp?.bytes === F.facts.cpPool.lpMint)) return lpHolders;
        if (opts.filters.some((f) => f.memcmp?.bytes === F.facts.rangePosition.nftMint)) return [nftHolder];
        throw new Error(`unexpected read of ${program}`);
      }
      if (method === "getMultipleAccounts") {
        return {
          value: params[0].map((a) => {
            if (a === F.accounts.cpConfig.address) return { data: [F.accounts.cpConfig.data, "base64"] };
            if (a === F.accounts.rangeConfig.address) return { data: [F.accounts.rangeConfig.data, "base64"] };
            if (a === F.facts.rangePosition.nftMint) return { owner: F.facts.rangePosition.nftProgram, data: ["", "base64"] };
            return null;
          }),
        };
      }
      throw new Error(`unexpected ${method}`);
    };
  }

  it("writes one row per pool with every holder summed", async () => {
    const rows = await readHour(fakeChain(), Date.UTC(2026, 11, 9, 13, 20));
    const pos = decodeLadderPosition(data("ladderPosition"));
    const bayla = rows.find((r) => r.pool === BAYLA.pool);
    expect(bayla).toMatchObject({ hour: "2026-12-09T13:00:00.000Z", kind: "ladder", mints: [BAYLA.mint], fees: null });
    expect(bayla.holders).toEqual({ [pos.owner]: pos.weight.toString() });
    // The other four staking pools are still written, empty: an hour with nobody staked counts.
    expect(rows.filter((r) => r.kind === "ladder").length).toBe(LADDER_POOLS.length);
    const cp = rows.find((r) => r.kind === "cpswap");
    expect(cp.holders).toEqual({ DJzJnSdybNQEBmrKJC17zJ4RJ7rHbXoznyrxwrhwDHqk: "7", "9bxWHLtNnfXDU6c6yeGfrgrBwh2jWxFe8tpLpVUqBsMk": "5" });
    expect(cp.fees.length).toBe(2);
    expect(Object.keys(cp.rates)).toEqual(["protocol", "fund"]);
    const range = rows.find((r) => r.kind === "range");
    const rp = decodeRangePool(F.accounts.rangePool.address, data("rangePool"));
    const rpos = decodeRangePosition(data("rangePosition"));
    expect(range.holders).toEqual(inRange(rpos, rp.tickCurrent) ? { GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd: rpos.liquidity.toString() } : {});
    // JSON-safe: what goes to the database has no bigint left in it.
    expect(() => JSON.stringify(rows)).not.toThrow();
  });
});

function decodeKey(a) {
  const ALPHA = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const c of a) n = n * 58n + BigInt(ALPHA.indexOf(c));
  const out = Buffer.alloc(32);
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(n & 255n);
    n >>= 8n;
  }
  return out;
}
