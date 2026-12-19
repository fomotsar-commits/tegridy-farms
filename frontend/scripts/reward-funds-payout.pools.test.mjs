// @vitest-environment node
// A staking pool's own coin given to the staker fund goes into that pool's rewards, whichever
// token standard it is (owner, 2026-12-18: "send the respective coins to the respective reward
// pools"): BAYLA, BOBO, SOY, BRAINLET, RIZZ, and Call to Arms' btrumpet and BIG BRAIN. The owner's
// payout tool proposes each pool's two steps on the coin's own token program, only for a pool
// the treasury vault holds, never twice, and closes the month only on each proposed pool's own
// executed notify_reward.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { REWARDS_DURATION_SECS as D, TOP_RUNG_YEARLY_LINE_BPS, ata, confirm, create, decodeLadderPool, isNotifyInto, ladderReload, ladderSteps, propose, topRungYearlyBps } from "./reward-funds-payout.mjs";
import { FUNDS, LADDER_POOLS, LADDER_PROGRAM, SQUADS_PROGRAM, TEAM_MULTISIG, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, TREASURY_VAULT } from "../src/lib/rewardFunds/constants.js";

const bySymbol = (s) => LADDER_POOLS.find((l) => l.symbol === s);
const BAYLA = LADDER_POOLS[0];
const BOBO = bySymbol("BOBO");
const BTRUMPET = bySymbol("btrumpet");
const BIG_BRAIN = bySymbol("BIG BRAIN");
/** The authority of btrumpet's and BIG BRAIN's pools until the vault takes each over (read 2026-12-19). */
const DEPLOYER = "Fu7mNAv67sRbKynEp7gpPLaaEGHcE2R5Sq89AMTEtTb6";
const member = Keypair.generate();

/** A staking pool account as bayla-ladder lays it out: the fields decodeLadderPool reads. */
function poolData({ mint, tokenProgram, authority, rewardVault, totalWeighted = 10n ** 12n, rate = 0n, finish = 0n, duration = 0n }) {
  const b = Buffer.alloc(508);
  Buffer.from("f19a6d0411b16dbc", "hex").copy(b, 0);
  new PublicKey(mint).toBuffer().copy(b, 10);
  new PublicKey(tokenProgram).toBuffer().copy(b, 42);
  new PublicKey(authority).toBuffer().copy(b, 75);
  new PublicKey(rewardVault).toBuffer().copy(b, 171);
  b.writeBigUInt64LE(totalWeighted, 251);
  b.writeBigUInt64LE(rate, 267);
  b.writeBigInt64LE(finish, 283);
  b.writeBigInt64LE(duration, 428);
  return b; // by default rate 0, window over, a million coins' weight staked: 1 to 2,219 raw a second passes.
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
/**
 * A connection that answers from these accounts. `authority`, `pool` and `treasuryProgram` take
 * a pool's symbol to what that pool (or the treasury's account for its coin) reads instead.
 */
function fakeConn({ authority = {}, pool = {}, treasuryProgram = {}, treasuryAccounts = true, txs = {} } = {}) {
  const accounts = { [TEAM_MULTISIG]: { owner: new PublicKey(SQUADS_PROGRAM), data: multisigData() } };
  for (const l of LADDER_POOLS) {
    accounts[l.pool] = {
      owner: new PublicKey(LADDER_PROGRAM),
      data: poolData({ mint: l.mint, tokenProgram: l.tokenProgram, authority: authority[l.symbol] ?? TREASURY_VAULT, rewardVault: l.notify.rewardVault, ...pool[l.symbol] }),
    };
  }
  const treasury = (k) => LADDER_POOLS.find((l) => l.notify.treasuryAccount === k.toBase58());
  const programOf = (l) => new PublicKey(treasuryProgram[l.symbol] ?? l.tokenProgram);
  return {
    getAccountInfo: async (k) => accounts[k.toBase58()] ?? (treasuryAccounts && treasury(k) ? { owner: programOf(treasury(k)), data: Buffer.alloc(0) } : null),
    getParsedAccountInfo: async (k) => ({
      value: treasuryAccounts && treasury(k) ? { owner: programOf(treasury(k)), data: { parsed: { info: { owner: TREASURY_VAULT, mint: treasury(k).mint } } } } : null,
    }),
    getTokenAccountBalance: async () => ({ value: { amount: "0" } }),
    getLatestBlockhash: async () => ({ blockhash: new PublicKey(Buffer.alloc(32, 1)).toBase58(), lastValidBlockHeight: 1 }),
    simulateTransaction: async () => ({ value: { err: null, unitsConsumed: 1, logs: [] } }),
    sendRawTransaction: async () => "sent",
    confirmTransaction: async () => ({ value: { err: null } }),
    getTransaction: async (sig) => txs[sig] ?? null,
  };
}
const coin = (ref) => ({ mint: ref.mint, symbol: ref.symbol, decimals: 6, tokenProgram: ref.tokenProgram, route: "ladder", amount: (2n * D).toString() });

const month = (refs = [BAYLA, BOBO, BTRUMPET, BIG_BRAIN]) => ({ period: "2027-01", funds: { stakers: { coins: refs.map(coin) }, lps: { coins: [] } } });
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

describe("every staking pool's own coin goes into that pool", () => {
  it("each pool records its coin's token program, its reward vault and the treasury's own account for the coin", () => {
    // Read on chain 2026-12-19: each pool's own token_program field, and its mint's owner.
    expect(LADDER_POOLS.map((l) => [l.symbol, l.tokenProgram === TOKEN_2022_PROGRAM ? "Token-2022" : l.tokenProgram === TOKEN_PROGRAM ? "classic" : "?"])).toEqual([
      ["BAYLA", "Token-2022"],
      ["BOBO", "classic"],
      ["SOY", "classic"],
      ["BRAINLET", "classic"],
      ["RIZZ", "classic"],
      ["btrumpet", "Token-2022"],
      ["BIG BRAIN", "classic"],
    ]);
    for (const l of LADDER_POOLS) expect(ata(TREASURY_VAULT, l.mint, l.tokenProgram).toBase58()).toBe(l.notify.treasuryAccount);
    expect(BIG_BRAIN).toMatchObject({ pool: "Dkd19vJ3cgta3TrkghwNpskFBGHLQK54snr6uWGVqB5Z", mint: "J9zjM2nn4DBYpFy3qrReaUzY66g4EFMwLa61YSGCpump", decimals: 6 });
    expect(BIG_BRAIN.notify.rewardVault).toBe("CQ34rm4HwZuHiR63jHGqyrAR5UhED3qtWKAR8nA4Pztz");
  });

  it("proposes both steps for each pool the vault holds, in the coins' order: vault 1 sends, vault 0 adds", async () => {
    const { lines } = await run(propose, { conn: fakeConn(), m: month() });
    expect(proposals(lines)).toEqual([
      expect.stringMatching(/^#44 \(vault 1\): stakers fund → treasury BAYLA account/),
      expect.stringMatching(/^#45 \(vault 0\): treasury → BAYLA staking rewards/),
      expect.stringMatching(/^#46 \(vault 1\): stakers fund → treasury BOBO account/),
      expect.stringMatching(/^#47 \(vault 0\): treasury → BOBO staking rewards/),
      expect.stringMatching(/^#48 \(vault 1\): stakers fund → treasury btrumpet account/),
      expect.stringMatching(/^#49 \(vault 0\): treasury → btrumpet staking rewards/),
      expect.stringMatching(/^#50 \(vault 1\): stakers fund → treasury BIG BRAIN account/),
      expect.stringMatching(/^#51 \(vault 0\): treasury → BIG BRAIN staking rewards/),
    ]);
  });

  it("moves a classic coin on the classic token program and a Token-2022 coin on Token-2022, end to end", () => {
    for (const ref of [BOBO, BIG_BRAIN, BAYLA, BTRUMPET]) {
      const [send, add] = ladderSteps(ref, coin(ref), 1n);
      const [transfer] = send.ixs;
      const [notify] = add.ixs;
      expect([ref.symbol, send.vaultIndex, add.vaultIndex]).toEqual([ref.symbol, FUNDS.stakers.vaultIndex, 0]);
      expect(transfer.programId.toBase58()).toBe(ref.tokenProgram);
      expect(transfer.keys.map((k) => k.pubkey.toBase58())).toEqual([ata(FUNDS.stakers.address, ref.mint, ref.tokenProgram).toBase58(), ref.mint, ref.notify.treasuryAccount, FUNDS.stakers.address]);
      expect(notify.programId.toBase58()).toBe(LADDER_PROGRAM);
      expect(notify.keys.map((k) => k.pubkey.toBase58())).toEqual([TREASURY_VAULT, ref.pool, ref.mint, ref.notify.treasuryAccount, ref.notify.rewardVault, ref.tokenProgram]);
    }
  });

  it("leaves btrumpet and BIG BRAIN in the fund while the deployer holds their pools, and still pays the rest", async () => {
    const { lines, text } = await run(propose, { conn: fakeConn({ authority: { btrumpet: DEPLOYER, "BIG BRAIN": DEPLOYER } }), m: month() });
    expect(text).toMatch(/btrumpet: NOT proposed, the treasury vault does not hold its staking pool yet/);
    expect(text).toMatch(/BIG BRAIN: NOT proposed, the treasury vault does not hold its staking pool yet/);
    expect(proposals(lines).map((l) => l.slice(0, 3))).toEqual(["#44", "#45", "#46", "#47"]);
  });

  it("holds a coin back, and says why, when the pool would refuse it or pay no one", async () => {
    const empty = await run(propose, { conn: fakeConn({ pool: { BOBO: { totalWeighted: 0n } } }), m: month([BOBO]) });
    expect(empty.text).toMatch(/BOBO: NOT proposed, nobody is staked in it/);
    expect(proposals(empty.lines)).toEqual([]);
    // Judged three days out, a four-year window with a year left at 10 raw a second has paid three
    // years since its load: 946,080,000 raw, far over the 252,288,000 raw given.
    const at = 3_000_000_000n + 3n * 86_400n;
    const live = await run(propose, { conn: fakeConn({ pool: { SOY: { rate: 10n, finish: at + 365n * 86_400n } } }), m: month([bySymbol("SOY")]), now: () => 3_000_000_000 });
    expect(live.text).toMatch(/SOY: NOT proposed, .*the rate would go down: it needs at least 946080000 raw by then/);
    expect(proposals(live.lines)).toEqual([]);
  });

  it("stops when a pool's reward vault, coin or token program is not the one recorded", async () => {
    await expect(run(propose, { conn: fakeConn({ pool: { btrumpet: { rewardVault: BAYLA.notify.rewardVault } } }), m: month() })).rejects.toThrow(/btrumpet staking pool is not as recorded/);
    await expect(run(propose, { conn: fakeConn({ pool: { BOBO: { tokenProgram: TOKEN_2022_PROGRAM } } }), m: month() })).rejects.toThrow(/BOBO staking pool is not as recorded/);
    await expect(run(propose, { conn: fakeConn({ treasuryProgram: { BOBO: TOKEN_2022_PROGRAM } }), m: month() })).rejects.toThrow(/treasury's BOBO account is not as recorded/);
  });

  it("asks for create first when the treasury has no account for the coin", async () => {
    await expect(run(propose, { conn: fakeConn({ treasuryAccounts: false }), m: month() })).rejects.toThrow(/BAYLA account .* is not on chain: run create first/);
  });

  it("create makes the treasury's account for each pool coin that lacks one", async () => {
    const { lines } = await run(create, { conn: fakeConn({ treasuryAccounts: false }), m: month() });
    expect(lines.filter((l) => l.includes("simulated"))).toEqual(
      [BAYLA, BOBO, BTRUMPET, BIG_BRAIN].map((l) => expect.stringContaining(`treasury's ${l.symbol} account ${l.notify.treasuryAccount}`)),
    );
    const { lines: none } = await run(create, { conn: fakeConn(), m: month() });
    expect(none.filter((l) => l.includes("simulated"))).toEqual([]);
  });

  it("writes down what it proposed, never proposes it twice, and confirm asks each pool for its own step 2", async () => {
    const m = month([BAYLA, BTRUMPET]);
    const out = outDir(m);
    const conn = fakeConn({
      authority: { btrumpet: DEPLOYER },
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

describe("the pool's own window", () => {
  const at = 1_000_000n;
  const base = { mint: BOBO.mint, tokenProgram: BOBO.tokenProgram, authority: TREASURY_VAULT, rewardVault: BOBO.notify.rewardVault };
  const NINETY = 7_776_000n;

  it("reads a 90-day pool's length, and four years where the bytes are zero (the build before reads them so)", () => {
    expect(decodeLadderPool(poolData(base)).rewardsDuration).toBe(0n);
    expect(decodeLadderPool(poolData({ ...base, duration: NINETY })).rewardsDuration).toBe(NINETY);
    expect(decodeLadderPool(poolData(base)).tokenProgram).toBe(TOKEN_PROGRAM);
  });

  it("spreads a new window over the pool's own length", () => {
    const four = ladderReload(decodeLadderPool(poolData(base)), 2n * D, at, 0n);
    const ninety = ladderReload(decodeLadderPool(poolData({ ...base, duration: NINETY })), 2n * D, at, 0n);
    expect([four.ok, four.rate]).toEqual([true, 2n]);
    expect([ninety.ok, ninety.rate]).toEqual([true, (2n * D) / NINETY]);
    // The smallest amount that is not refused: one raw a second over the window.
    expect(ladderReload(decodeLadderPool(poolData({ ...base, duration: NINETY })), NINETY - 1n, at, 0n).problems).toContain("the rate would round to zero");
  });

  it("mid-window, needs what the pool paid since its last load, judged on its own length", () => {
    // 90 days, 10 raw a second, 30 days left: 60 days paid = 51,840,000 raw.
    const pool = decodeLadderPool(poolData({ ...base, duration: NINETY, rate: 10n, finish: at + 30n * 86_400n }));
    const need = ladderReload(pool, 1n, at, 10n ** 12n).minimum;
    expect(need).toBe(10n * 60n * 86_400n);
    expect(ladderReload(pool, need, at, 10n ** 12n).ok).toBe(true);
    expect(ladderReload(pool, need - NINETY, at, 10n ** 12n).problems).toEqual([expect.stringMatching(/the rate would go down/)]);
  });

  it("refuses a live tail longer than the pool's length, as the program does (RewardPeriodNotComplete)", () => {
    const pool = decodeLadderPool(poolData({ ...base, duration: NINETY, rate: 10n, finish: at + NINETY + 1n }));
    expect(ladderReload(pool, 10n ** 9n, at, 10n ** 12n).problems).toContain("its live reward window is longer than the pool's length (RewardPeriodNotComplete)");
  });
});

describe("the 28% line (2026-09-17)", () => {
  const at = 1_000_000n;
  const base = { mint: BOBO.mint, tokenProgram: BOBO.tokenProgram, authority: TREASURY_VAULT, rewardVault: BOBO.notify.rewardVault };

  it("reckons a 4.00x lock's yearly rate as the ladder's own reload tool does", () => {
    // The ladder tool's own case: 2M BAYLA over 90 days at the pool's 2026-12-17 weight.
    expect(topRungYearlyBps(257_201n, 127_030_090_361_077n)).toBe(2_554n);
    expect(topRungYearlyBps(1n, 0n)).toBeNull();
    expect(TOP_RUNG_YEARLY_LINE_BPS).toBe(2_800n);
  });

  it("holds back an amount that would pay a 4.00x lock over 28% a year, unless told to allow it", () => {
    // A million coins' weight over four years: 2,219 raw a second is 27.99%, 2,300 is 29.01%.
    const pool = decodeLadderPool(poolData(base));
    expect(ladderReload(pool, 2_219n * D, at, 0n)).toMatchObject({ ok: true, topRungBps: 2_799n });
    const high = ladderReload(pool, 2_300n * D, at, 0n);
    expect(high.ok).toBe(false);
    expect(high.problems).toEqual([expect.stringMatching(/^a 4\.00x lock would earn 29\.01% a year at today's weight, above the 28\.00% line/)]);
    expect(ladderReload(pool, 2_300n * D, at, 0n, { allowHighRate: true }).ok).toBe(true);
  });

  it("propose leaves such a coin in the fund and says why, and proposes it when allowed", async () => {
    const big = (ref) => ({ ...coin(ref), amount: (2_300n * D).toString() });
    const monthOf = (coins) => ({ ...month([]), funds: { stakers: { coins }, lps: { coins: [] } } });
    const held = await run(propose, { conn: fakeConn(), m: monthOf([big(BOBO)]) });
    expect(held.text).toMatch(/BOBO: NOT proposed, a 4\.00x lock would earn 29\.01% a year .*above the 28\.00% line/);
    expect(proposals(held.lines)).toEqual([]);
    const allowed = await run(propose, { conn: fakeConn(), m: monthOf([big(BOBO)]), allowHighRate: true });
    expect(allowed.text).toMatch(/BOBO: a 4\.00x lock would then earn 29\.01% a year at today's weight \(ABOVE the 28\.00% line/);
    expect(proposals(allowed.lines)).toHaveLength(2);
  });
});
