// @vitest-environment node
// The owner's payout tool: its instructions against the programs' own account lists, and the
// BAYLA reload estimate against the staking program's maths (bayla-ladder math.rs, lib.rs).
import { createHash } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  PRECISION,
  REWARDS_DURATION_SECS,
  ata,
  checkDistributor,
  createAtaIdempotentIx,
  ladderReload,
  notifyRewardIx,
  syncNativeIx,
  transferCheckedIx,
} from "./reward-funds-payout.mjs";
import {
  BAYLA_REWARD_VAULT,
  FUNDS,
  LADDER_POOLS,
  LADDER_PROGRAM,
  NATIVE_MINT,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  TREASURY_BAYLA_ACCOUNT,
  TREASURY_VAULT,
} from "../src/lib/rewardFunds/constants.js";
import { classicAta } from "../src/lib/rewardFunds/jito.js";

const BAYLA = LADDER_POOLS[0];
const D = REWARDS_DURATION_SECS;
const keys = (ix) => ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]);

describe("instructions", () => {
  it("notify_reward: Anchor's tag, amount, from_budget 0, and NotifyReward's six accounts in order", () => {
    const ix = notifyRewardIx({ authority: TREASURY_VAULT, pool: BAYLA.pool, mint: BAYLA.mint, funderAta: TREASURY_BAYLA_ACCOUNT, rewardVault: BAYLA_REWARD_VAULT, tokenProgram: TOKEN_2022_PROGRAM, amount: 126_144_000n });
    expect(ix.programId.toBase58()).toBe(LADDER_PROGRAM);
    const d = Buffer.from(ix.data);
    expect(d.subarray(0, 8)).toEqual(createHash("sha256").update("global:notify_reward").digest().subarray(0, 8));
    expect(d.readBigUInt64LE(8)).toBe(126_144_000n);
    expect(d.readBigUInt64LE(16)).toBe(0n);
    expect(d.length).toBe(24);
    // lib.rs NotifyReward: authority (signer), pool (mut), mint, funder_ata (mut), reward_vault (mut), token_program.
    expect(keys(ix)).toEqual([
      [TREASURY_VAULT, true, false],
      [BAYLA.pool, false, true],
      [BAYLA.mint, false, false],
      [TREASURY_BAYLA_ACCOUNT, false, true],
      [BAYLA_REWARD_VAULT, false, true],
      [TOKEN_2022_PROGRAM, false, false],
    ]);
  });

  it("transfer_checked, create-idempotent and sync_native carry the token programs' own codes", () => {
    const t = transferCheckedIx({ source: TREASURY_BAYLA_ACCOUNT, mint: BAYLA.mint, destination: BAYLA_REWARD_VAULT, owner: TREASURY_VAULT, amount: 5n, decimals: 6, tokenProgram: TOKEN_2022_PROGRAM });
    expect([...t.data]).toEqual([12, 5, 0, 0, 0, 0, 0, 0, 0, 6]);
    expect(keys(t).map((k) => k.slice(1))).toEqual([[false, true], [false, false], [false, true], [true, false]]);
    const c = createAtaIdempotentIx({ payer: TREASURY_VAULT, owner: FUNDS.stakers.address, mint: NATIVE_MINT, tokenProgram: TOKEN_PROGRAM });
    expect([...c.data]).toEqual([1]);
    expect(c.keys[1].pubkey.toBase58()).toBe(classicAta(FUNDS.stakers.address, NATIVE_MINT).toBase58());
    expect([...syncNativeIx(TREASURY_BAYLA_ACCOUNT).data]).toEqual([17]);
  });

  it("finds the treasury's BAYLA account where it is on chain", () => {
    expect(ata(TREASURY_VAULT, BAYLA.mint, TOKEN_2022_PROGRAM).toBase58()).toBe(TREASURY_BAYLA_ACCOUNT);
  });
});

describe("a claim list is checked before any coin moves into it", () => {
  const coin = { mint: NATIVE_MINT, root: "ab".repeat(32), amount: "1000", wallets: 3, distributor: "X" };
  const good = {
    admin: FUNDS.lps.address,
    mint: NATIVE_MINT,
    root: coin.root,
    maxTotalClaim: 1000n,
    maxNumNodes: 3n,
    clawbackReceiver: classicAta(FUNDS.lps.address, NATIVE_MINT).toBase58(),
    clawedBack: false,
  };
  it("passes the list it built", () => {
    expect(() => checkDistributor(good, { coin, fund: "lps" })).not.toThrow();
  });
  it.each([
    ["admin", FUNDS.stakers.address],
    ["root", "cd".repeat(32)],
    ["maxTotalClaim", 1001n],
    ["maxNumNodes", 4n],
    ["clawbackReceiver", new PublicKey(Buffer.alloc(32, 9)).toBase58()],
    ["clawedBack", true],
    ["mint", BAYLA.mint],
  ])("refuses one whose %s differs", (field, value) => {
    expect(() => checkDistributor({ ...good, [field]: value }, { coin, fund: "lps" })).toThrow(field);
  });
});

describe("adding BAYLA to the staking pool's rewards", () => {
  const R = 1_000n; // raw per second
  const live = { rewardRate: R, periodFinish: 10_000_000n, lastUpdate: 0n, totalWeighted: 1n, emitted: 0n, paid: 0n };
  const at = 10_000_000n - 1_000_000n; // a million seconds left of the window
  const bigVault = 10n ** 18n;

  it("mid-window, the smallest top-up is what the window has emitted since: R x (D - remaining)", () => {
    const min = R * (D - 1_000_000n);
    const ok = ladderReload(live, min, at, bigVault);
    expect(ok.minimum).toBe(min);
    expect(ok.rate).toBe(R);
    expect(ok.ok).toBe(true);
    const short = ladderReload(live, min - 1n, at, bigVault);
    expect(short.rate).toBe(R - 1n);
    expect(short.problems.join()).toMatch(/go down/);
  });

  it("after the window, any amount of at least one raw per second", () => {
    const over = { ...live, periodFinish: 0n };
    expect(ladderReload(over, D, at, bigVault)).toMatchObject({ rate: 1n, ok: true });
    expect(ladderReload(over, D - 1n, at, bigVault).problems.join()).toMatch(/zero/);
  });

  it("refuses a rate too small to pay the pool's weight (M-2)", () => {
    const heavy = { ...live, periodFinish: 0n, totalWeighted: 2n * PRECISION };
    expect(ladderReload(heavy, D, at, bigVault).problems.join()).toMatch(/M-2/);
    expect(ladderReload(heavy, 2n * D, at, bigVault).ok).toBe(true);
  });

  it("refuses a rate the reward vault cannot cover (RewardTooHigh)", () => {
    const over = { ...live, periodFinish: 0n, emitted: 5n * D, paid: 0n };
    // The vault holds the 5D owed; adding D covers a rate of 1, not more.
    expect(ladderReload(over, D, at, 5n * D).ok).toBe(true);
    expect(ladderReload(over, D, at, 5n * D - 1n).problems.join()).toMatch(/RewardTooHigh/);
  });
});
