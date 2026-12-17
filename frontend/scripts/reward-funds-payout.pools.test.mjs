// @vitest-environment node
// A coin paid through its own staking pool (Token-2022: Jito's claim program cannot pay it):
// BAYLA, and btrumpet since its pool was created (owner, 2026-12-17). The owner's payout tool
// proposes each pool's two steps only for a pool the treasury vault holds, never twice, and
// closes the month only on each proposed pool's own executed notify_reward.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { REWARDS_DURATION_SECS as D, ata, confirm, create, isNotifyInto, propose } from "./reward-funds-payout.mjs";
import { LADDER_POOLS, LADDER_PROGRAM, NOTIFY_POOLS, SQUADS_PROGRAM, TEAM_MULTISIG, TOKEN_2022_PROGRAM, TREASURY_VAULT } from "../src/lib/rewardFunds/constants.js";

const BAYLA = LADDER_POOLS[0];
const BTRUMPET = LADDER_POOLS.find((l) => l.symbol === "btrumpet");
/** btrumpet's pool's authority until the vault's proposal #43 executes (read 2026-12-17). */
const DEPLOYER = "Fu7mNAv67sRbKynEp7gpPLaaEGHcE2R5Sq89AMTEtTb6";
const member = Keypair.generate();

/** A staking pool account as bayla-ladder lays it out: the fields decodeLadderPool reads. */
function poolData({ mint, authority, rewardVault }) {
  const b = Buffer.alloc(508);
  Buffer.from("f19a6d0411b16dbc", "hex").copy(b, 0);
  new PublicKey(mint).toBuffer().copy(b, 10);
  new PublicKey(authority).toBuffer().copy(b, 75);
  new PublicKey(rewardVault).toBuffer().copy(b, 171);
  return b; // rate 0, window over, nobody staked: any amount of at least D raw passes.
}
/** The team multisig as decodeMultisig reads it: threshold 2, last index 43, one member (ours). */
function multisigData() {
  const b = Buffer.alloc(100 + 33);
  b.writeUInt16LE(2, 72);
  b.writeBigUInt64LE(43n, 78);
  b.writeUInt32LE(1, 96);
  member.publicKey.toBuffer().copy(b, 100);
  b[132] = 7;
  return b;
}
/** A connection that answers from these accounts. */
function fakeConn({ btrumpetAuthority = TREASURY_VAULT, btrumpetRewardVault = BTRUMPET.notify.rewardVault, treasuryAccounts = true, txs = {} } = {}) {
  const accounts = {
    [TEAM_MULTISIG]: { owner: new PublicKey(SQUADS_PROGRAM), data: multisigData() },
    [BAYLA.pool]: { owner: new PublicKey(LADDER_PROGRAM), data: poolData({ mint: BAYLA.mint, authority: TREASURY_VAULT, rewardVault: BAYLA.notify.rewardVault }) },
    [BTRUMPET.pool]: { owner: new PublicKey(LADDER_PROGRAM), data: poolData({ mint: BTRUMPET.mint, authority: btrumpetAuthority, rewardVault: btrumpetRewardVault }) },
  };
  const treasury = (k) => NOTIFY_POOLS.find((l) => l.notify.treasuryAccount === k.toBase58());
  return {
    getAccountInfo: async (k) => accounts[k.toBase58()] ?? (treasuryAccounts && treasury(k) ? { owner: new PublicKey(TOKEN_2022_PROGRAM), data: Buffer.alloc(0) } : null),
    getParsedAccountInfo: async (k) => ({
      value: treasuryAccounts && treasury(k) ? { owner: new PublicKey(TOKEN_2022_PROGRAM), data: { parsed: { info: { owner: TREASURY_VAULT, mint: treasury(k).mint } } } } : null,
    }),
    getTokenAccountBalance: async () => ({ value: { amount: "0" } }),
    getLatestBlockhash: async () => ({ blockhash: new PublicKey(Buffer.alloc(32, 1)).toBase58(), lastValidBlockHeight: 1 }),
    simulateTransaction: async () => ({ value: { err: null, unitsConsumed: 1, logs: [] } }),
    sendRawTransaction: async () => "sent",
    confirmTransaction: async () => ({ value: { err: null } }),
    getTransaction: async (sig) => txs[sig] ?? null,
  };
}
const coin = (ref) => ({ mint: ref.mint, symbol: ref.symbol, decimals: 6, tokenProgram: TOKEN_2022_PROGRAM, route: "ladder", amount: (2n * D).toString() });

const month = () => ({ period: "2027-01", funds: { stakers: { coins: [coin(BAYLA), coin(BTRUMPET)] }, lps: { coins: [] } } });
function outDir(m) {
  const out = mkdtempSync(join(tmpdir(), "reward-funds-"));
  mkdirSync(join(out, m.period));
  writeFileSync(join(out, m.period, "manifest.json"), JSON.stringify(m));
  writeFileSync(join(out, "ledger.json"), JSON.stringify({ pending: m.period }));
  return out;
}
const AMOUNT = 2n * D;
/** A transaction as an executed Squads proposal reads: the staking program invoked inside it,
 *  the pool's reward vault (account 2) growing by `grew`. */
const notifyTx = (ref, { err = null, log = "Program log: Instruction: NotifyReward", grew = AMOUNT } = {}) => ({
  meta: {
    err,
    logMessages: [`Program ${LADDER_PROGRAM} invoke [2]`, log],
    loadedAddresses: { writable: [], readonly: [] },
    preTokenBalances: [{ accountIndex: 2, uiTokenAmount: { amount: "1000" } }],
    postTokenBalances: [{ accountIndex: 2, uiTokenAmount: { amount: (1000n + grew).toString() } }],
  },
  transaction: { message: { staticAccountKeys: [TREASURY_VAULT, ref.pool, ref.notify.rewardVault].map((k) => new PublicKey(k)) } },
});
const proposals = (lines) => lines.filter((l) => /^#\d+/.test(l));
const run = async (fn, args) => {
  const lines = [];
  const code = await fn({ member, payer: member, out: "unused", period: "2027-01", broadcast: false, ...args, log: (l) => lines.push(l) });
  return { code, lines, text: lines.join("\n") };
};

describe("btrumpet joins BAYLA's route", () => {
  it("is the Token-2022 coin of its own pool, with the treasury's own account for it", () => {
    expect(NOTIFY_POOLS.map((l) => l.symbol)).toEqual(["BAYLA", "btrumpet"]);
    expect(BTRUMPET).toMatchObject({ pool: "9jFFoisaLGVFyHMCeM4F2sUoia9xuS5RjwJ5bjDd5uF4", mint: "5EXxJQ7cM7UmHiLbHWicT66RTtfM8AMqq4J3ibuhpump", decimals: 6 });
    expect(BTRUMPET.notify.rewardVault).toBe("3NwzLmaYyMTmu5grQyBWGienyB5tBzi4QMKGiTe9kGCJ");
    expect(ata(TREASURY_VAULT, BTRUMPET.mint, TOKEN_2022_PROGRAM).toBase58()).toBe(BTRUMPET.notify.treasuryAccount);
  });

  it("proposes both steps for each pool the vault holds: vault 1 sends, vault 0 adds", async () => {
    const { lines } = await run(propose, { conn: fakeConn(), m: month() });
    expect(proposals(lines)).toEqual([
      expect.stringMatching(/^#44 \(vault 1\): stakers fund → treasury BAYLA account/),
      expect.stringMatching(/^#45 \(vault 0\): treasury → BAYLA staking rewards/),
      expect.stringMatching(/^#46 \(vault 1\): stakers fund → treasury btrumpet account/),
      expect.stringMatching(/^#47 \(vault 0\): treasury → btrumpet staking rewards/),
    ]);
  });

  it("leaves btrumpet in the fund while its pool is still the deployer's, and still pays BAYLA", async () => {
    const { lines, text } = await run(propose, { conn: fakeConn({ btrumpetAuthority: DEPLOYER }), m: month() });
    expect(text).toMatch(/btrumpet: NOT proposed, the treasury vault does not hold its staking pool yet/);
    expect(proposals(lines).map((l) => l.slice(0, 3))).toEqual(["#44", "#45"]);
  });

  it("stops when a pool's reward vault is not the one recorded", async () => {
    await expect(run(propose, { conn: fakeConn({ btrumpetRewardVault: BAYLA.notify.rewardVault }), m: month() })).rejects.toThrow(/btrumpet staking pool is not as recorded/);
  });

  it("asks for create first when the treasury has no account for the coin", async () => {
    await expect(run(propose, { conn: fakeConn({ treasuryAccounts: false }), m: month() })).rejects.toThrow(/BAYLA account .* is not on chain: run create first/);
  });

  it("create makes the treasury's account for each pool coin that lacks one", async () => {
    const { lines } = await run(create, { conn: fakeConn({ treasuryAccounts: false }), m: month() });
    expect(lines.filter((l) => l.includes("simulated"))).toEqual([
      expect.stringContaining(`treasury's BAYLA account ${BAYLA.notify.treasuryAccount}`),
      expect.stringContaining(`treasury's btrumpet account ${BTRUMPET.notify.treasuryAccount}`),
    ]);
    const { lines: none } = await run(create, { conn: fakeConn(), m: month() });
    expect(none.filter((l) => l.includes("simulated"))).toEqual([]);
  });

  it("writes down what it proposed, never proposes it twice, and confirm asks each pool for its own step 2", async () => {
    const m = month();
    const out = outDir(m);
    const conn = fakeConn({
      btrumpetAuthority: DEPLOYER,
      txs: {
        baylaStep2: notifyTx(BAYLA),
        btrumpetStep2: notifyTx(BTRUMPET),
        stake: notifyTx(BAYLA, { log: "Program log: Instruction: Stake" }),
        // The treasury's own reload of the same pool: a notify_reward too, of another amount.
        reload: notifyTx(BAYLA, { grew: 2_000_000_000_000n }),
      },
    });
    await run(propose, { conn, m, out, broadcast: true });
    const read = () => JSON.parse(readFileSync(join(out, m.period, "manifest.json"), "utf-8")).funds.stakers.coins;
    expect(read().map((c) => [c.symbol, c.proposed])).toEqual([["BAYLA", [44, 45]], ["btrumpet", undefined]]);

    const again = await run(propose, { conn, m, out });
    expect(again.text).toMatch(/BAYLA: already proposed as #44 and #45/);
    expect(proposals(again.lines)).toEqual([]);

    // A stake into BAYLA's pool, a reload of it, or btrumpet's notify, is not BAYLA's step 2.
    const early = await run(confirm, { conn, m, out, ladderSignatures: ["stake", "reload", "btrumpetStep2"] });
    expect(early.code).toBe(1);
    expect(early.text).toMatch(/not yet: BAYLA: proposed as #44 and #45/);

    // With it the month closes; btrumpet, never proposed, stays in the fund for the next.
    const done = await run(confirm, { conn, m, out, ladderSignatures: ["btrumpetStep2", "baylaStep2"] });
    expect(done.code).toBe(0);
    expect(done.text).toMatch(/btrumpet: not proposed this month, so it stays in the fund/);
    expect(read().map((c) => [c.symbol, c.ladderPaid])).toEqual([["BAYLA", "baylaStep2"], ["btrumpet", undefined]]);
    expect(JSON.parse(readFileSync(join(out, "ledger.json"), "utf-8")).pending).toBe(null);
  });

  it("a notify_reward counts only when it succeeded, into that pool, logged NotifyReward and added exactly the month's amount", () => {
    expect(isNotifyInto(notifyTx(BTRUMPET), BTRUMPET, AMOUNT)).toBe(true);
    expect(isNotifyInto(notifyTx(BAYLA), BTRUMPET, AMOUNT)).toBe(false);
    expect(isNotifyInto(notifyTx(BTRUMPET, { err: { InstructionError: [0, "Custom"] } }), BTRUMPET, AMOUNT)).toBe(false);
    expect(isNotifyInto(notifyTx(BTRUMPET, { log: "Program log: Instruction: ClaimRewards" }), BTRUMPET, AMOUNT)).toBe(false);
    expect(isNotifyInto(notifyTx(BTRUMPET, { grew: AMOUNT - 1n }), BTRUMPET, AMOUNT)).toBe(false);
    expect(isNotifyInto(null, BTRUMPET, AMOUNT)).toBe(false);
  });
});
