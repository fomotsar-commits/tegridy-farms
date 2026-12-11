// @vitest-environment node
// The owner's LP reward rounds (owner, 2026-12-10): the LP fund starts, extends and reclaims a
// range pool's per-second reward. Held against the range program's own source (account order,
// limits, admin), the site's decoder, and real mainnet accounts (lp-reward-round.fixtures.json).
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_LEAD_SECS,
  FIX_BUILD,
  LP_FUND,
  MAX_DAYS,
  MIN_DAYS,
  OPERATION_ACCOUNT,
  RANGE_ADMIN,
  RANGE_PROGRAM,
  coins,
  collectRemainingIx,
  decodeMint,
  decodeOperation,
  decodeRangePool,
  emissionsFor,
  initializeRewardIx,
  isFixBuild,
  paidIn,
  parseCoins,
  perDay,
  planReclaim,
  planRound,
  rewardVaultPda,
  roundIx,
  setRewardParamsIx,
} from "./lp-reward-round.mjs";
import { createAndProposeIxs } from "./lib/squads-vault-tx.mjs";
import { RANGE_PROGRAM as FUNDS_RANGE_PROGRAM, FUNDS, TEAM_MULTISIG, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "../src/lib/rewardFunds/constants.js";
import { RANGE_PROGRAM_ADDRESS } from "../src/lib/solana/clmm/programId";
import { POOL_STATE_OFFSETS, REWARD_INFO_LEN, REWARD_INFO_OFFSETS, decodePoolState } from "../src/lib/solana/clmm/program";

const FX = JSON.parse(readFileSync(new URL("./lp-reward-round.fixtures.json", import.meta.url), "utf-8"));
const SRC = new URL("../../solana/tegridy-clmm/programs/amm/src/", import.meta.url);
const rust = (p) => readFileSync(new URL(p, SRC), "utf-8");
const BAYLA = FX.baylaMint.address;
const WSOL = FX.wsolMint.address;
const POOL = FX.pool.address;
const poolBytes = () => Buffer.from(FX.pool.data, "base64");
const DAY = 86_400;
const MEMBER = "5QHzAqbGk3W8qGRBHCMyWjhLXf8YJcs3yPEh14Ymcwgz";
const W = (i) => Keypair.fromSeed(createHash("sha256").update(`coin${i}`).digest()).publicKey.toBase58();
const op = (owners = [LP_FUND], whitelist = []) => ({ owners, whitelist });
const bayla = () => decodeMint({ owner: FX.baylaMint.owner, data: Buffer.from(FX.baylaMint.data, "base64") });
const plainCoin = (over = {}) => ({ program: TOKEN_PROGRAM, decimals: 6, freezeAuthority: null, extensions: [], ...over });
// A time like the chain's, and a start 72 hours out on a whole hour.
const NOW = 1_797_000_000;
const FROM = Math.ceil((NOW + DEFAULT_LEAD_SECS) / 3600) * 3600;
const slotOf = (over) => ({ state: 2, initialized: true, openTime: NOW - 10 * DAY, endTime: NOW + 30 * DAY, lastUpdateTime: NOW, eps: emissionsFor(1_000_000_000n, 40 * DAY), totalEmitted: 0n, claimed: 0n, mint: BAYLA, vault: rewardVaultPda(POOL, BAYLA).toBase58(), authority: LP_FUND, ...over });
const EMPTY = { state: 0, initialized: false, openTime: 0, endTime: 0, lastUpdateTime: 0, eps: 0n, totalEmitted: 0n, claimed: 0n, mint: PublicKey.default.toBase58(), vault: PublicKey.default.toBase58(), authority: PublicKey.default.toBase58() };
const poolWith = (...rewards) => {
  const p = decodeRangePool(poolBytes());
  return { ...p, rewards: [...rewards, EMPTY, EMPTY, EMPTY].slice(0, 3) };
};
const plan = (over) => planRound({ pool: poolWith(), poolAddress: POOL, mint: BAYLA, coin: bayla(), operation: op(), amount: 2_000_000_000_000n, days: 90, from: FROM, now: NOW, ...over });

/** Field names, signer and writable, in order, from a Rust `#[derive(Accounts)] pub struct`. */
function accountsOf(source, struct) {
  const body = source.slice(source.indexOf(`pub struct ${struct}<`));
  const block = body.slice(body.indexOf("{") + 1, body.indexOf("\n}"));
  const out = [];
  let attrs = "";
  for (const line of block.split("\n")) {
    const f = /^\s*pub (\w+):\s*(.+?),?\s*$/.exec(line);
    if (f) {
      out.push({ name: f[1], signer: /Signer</.test(f[2]), writable: /\bmut\b/.test(attrs) });
      attrs = "";
    } else if (!/^\s*\/\//.test(line)) attrs += line;
  }
  return out;
}
const flags = (ix) => ix.keys.map((k) => ({ signer: k.isSigner, writable: k.isWritable }));

describe("the range program, as this tool assumes it", () => {
  it("is the one program everyone names, with the vault as its admin and the operation account at its seed", () => {
    expect(RANGE_PROGRAM).toBe(RANGE_PROGRAM_ADDRESS);
    expect(RANGE_PROGRAM).toBe(FUNDS_RANGE_PROGRAM);
    expect(rust("lib.rs")).toContain(`declare_id!("${RANGE_PROGRAM}")`);
    // The non-devnet, non-localnet admin: the line after the cfg that names neither.
    expect(rust("lib.rs")).toMatch(new RegExp(`cfg\\(all\\(not\\(feature = "devnet"\\), not\\(feature = "localnet"\\)\\)\\)\\]\\s*pub const ID: Pubkey = pubkey!\\("${RANGE_ADMIN}"\\)`));
    // The address the range repair pack makes (its START-HERE, 2026-11-14).
    expect(OPERATION_ACCOUNT).toBe("GCH4ofiz2VudHQUizCKMYivGLFk37Ljdbq3JoNM22naM");
    expect(rust("states/operation_account.rs")).toContain('pub const OPERATION_SEED: &str = "operation";');
  });

  it("allows a first round of 7 to 90 days, as the program's mainnet build does", () => {
    const limits = rust("states/pool.rs").split('#[cfg(not(feature = "paramset"))]')[1];
    expect(limits).toContain("MIN_REWARD_PERIOD: u64 = 7 * 24 * 60 * 60;");
    expect(limits).toContain("MAX_REWARD_PERIOD: u64 = 90 * 24 * 60 * 60;");
    expect([MIN_DAYS, MAX_DAYS]).toEqual([7, 90]);
  });

  it("puts every account in the order, and with the signer and writable flags, of the program's own structs", () => {
    const pool = new PublicKey(POOL);
    const init = initializeRewardIx({ funder: LP_FUND, funderAta: W(1), ammConfig: W(2), pool, mint: BAYLA, tokenProgram: TOKEN_2022_PROGRAM, openTime: 1, endTime: 2, eps: 3n });
    const initSpec = accountsOf(rust("instructions/initialize_reward.rs"), "InitializeReward");
    expect(initSpec.map((a) => a.name)).toEqual(["reward_funder", "funder_token_account", "amm_config", "pool_state", "operation_state", "reward_token_mint", "reward_token_vault", "reward_token_program", "system_program", "rent"]);
    expect(flags(init)).toEqual(initSpec.map(({ signer, writable }) => ({ signer, writable: writable || signer })));
    expect(init.keys[4].pubkey.toBase58()).toBe(OPERATION_ACCOUNT);
    expect(init.keys[6].pubkey.equals(rewardVaultPda(pool, BAYLA))).toBe(true);

    const set = setRewardParamsIx({ authority: LP_FUND, authorityAta: W(1), ammConfig: W(2), pool, mint: BAYLA, slot: 0, eps: 3n, openTime: 1, endTime: 2 });
    const setSpec = accountsOf(rust("instructions/set_reward_params.rs"), "SetRewardParams");
    expect(setSpec.map((a) => a.name)).toEqual(["authority", "amm_config", "pool_state", "operation_state", "token_program", "token_program_2022"]);
    expect(flags(set).slice(0, 6)).toEqual(setSpec.map(({ signer, writable }) => ({ signer, writable })));
    // Remaining accounts, read in this order when the round costs anything: the pool's reward
    // account, the payer's account, the coin.
    expect(set.keys.slice(6).map((k) => [k.pubkey.toBase58(), k.isWritable])).toEqual([[rewardVaultPda(pool, BAYLA).toBase58(), true], [W(1), true], [BAYLA, false]]);

    const back = collectRemainingIx({ funder: LP_FUND, funderAta: W(1), pool, mint: BAYLA, slot: 1 });
    const backSpec = accountsOf(rust("instructions/collect_remaining_rewards.rs"), "CollectRemainingRewards");
    expect(backSpec.map((a) => a.name)).toEqual(["reward_funder", "funder_token_account", "pool_state", "reward_token_vault", "reward_vault_mint", "token_program", "token_program_2022", "memo_program"]);
    expect(flags(back)).toEqual(backSpec.map(({ signer, writable }) => ({ signer, writable })));
  });

  it("encodes each instruction's arguments as the program reads them", () => {
    const d = (name) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
    const init = initializeRewardIx({ funder: LP_FUND, funderAta: W(1), ammConfig: W(2), pool: POOL, mint: BAYLA, tokenProgram: TOKEN_2022_PROGRAM, openTime: 1_800_000_000, endTime: 1_807_776_000, eps: (1n << 100n) + 7n });
    expect(init.data.subarray(0, 8)).toEqual(d("initialize_reward"));
    expect(init.data.readBigUInt64LE(8)).toBe(1_800_000_000n);
    expect(init.data.readBigUInt64LE(16)).toBe(1_807_776_000n);
    expect(init.data.readBigUInt64LE(24) + (init.data.readBigUInt64LE(32) << 64n)).toBe((1n << 100n) + 7n);
    expect(init.data.length).toBe(40);
    // set_reward_params(reward_index u8, emissions u128, open u64, end u64)
    const set = setRewardParamsIx({ authority: LP_FUND, authorityAta: W(1), ammConfig: W(2), pool: POOL, mint: BAYLA, slot: 2, eps: 5n, openTime: 9, endTime: 10 });
    expect([...set.data.subarray(0, 8)]).toEqual([...d("set_reward_params")]);
    expect(set.data[8]).toBe(2);
    expect(set.data.readBigUInt64LE(9)).toBe(5n);
    expect(set.data.readBigUInt64LE(25)).toBe(9n);
    expect(set.data.readBigUInt64LE(33)).toBe(10n);
    expect(set.data.length).toBe(41);
    expect(rust("lib.rs")).toMatch(/pub fn set_reward_params<'info>\(\s*ctx: Context<'info, SetRewardParams<'info>>,\s*reward_index: u8,\s*emissions_per_second_x64: u128,\s*open_time: u64,\s*end_time: u64,/);
    expect(rust("instructions/initialize_reward.rs")).toMatch(/pub struct InitializeRewardParam \{[^}]*pub open_time: u64,[^}]*pub end_time: u64,[^}]*pub emissions_per_second_x64: u128,/);
  });
});

describe("reading the chain", () => {
  it("reads the BAYLA/SOL range pool as the site does", () => {
    const p = decodeRangePool(poolBytes());
    const site = decodePoolState(POOL, poolBytes());
    expect(p).toMatchObject({ ammConfig: FX.ammConfig.address, owner: "8UMw5qBne1gcWHbvpSJwQzH94uforGqDFtYVA9doW6jV", mint0: WSOL, mint1: BAYLA, liquidity: site.liquidity, status: site.status });
    expect(p.rewards.map((r) => r.initialized)).toEqual([false, false, false]);
    expect(FX.pool.owner).toBe(RANGE_PROGRAM);
  });

  it("reads a reward place's every field where the site does", () => {
    const b = poolBytes();
    const at = POOL_STATE_OFFSETS.rewardInfos + REWARD_INFO_LEN; // the second place
    const o = REWARD_INFO_OFFSETS;
    b[at + o.rewardState] = 2;
    b.writeBigUInt64LE(1_800_000_000n, at + o.openTime);
    b.writeBigUInt64LE(1_807_776_000n, at + o.endTime);
    b.writeBigUInt64LE(1_800_000_123n, at + o.lastUpdateTime);
    b.writeBigUInt64LE(11n, at + o.emissionsPerSecondX64);
    b.writeBigUInt64LE(3n, at + o.emissionsPerSecondX64 + 8);
    b.writeBigUInt64LE(77n, at + o.rewardTotalEmitted);
    b.writeBigUInt64LE(5n, at + o.rewardClaimed);
    new PublicKey(BAYLA).toBuffer().copy(b, at + o.tokenMint);
    new PublicKey(W(3)).toBuffer().copy(b, at + o.tokenVault);
    new PublicKey(LP_FUND).toBuffer().copy(b, at + o.authority);
    const mine = decodeRangePool(b).rewards[1];
    const site = decodePoolState(POOL, b).rewardInfos[1];
    expect(mine).toMatchObject({ initialized: true, openTime: 1_800_000_000, endTime: 1_807_776_000, lastUpdateTime: 1_800_000_123, eps: (3n << 64n) + 11n, totalEmitted: 77n, claimed: 5n, mint: BAYLA, vault: W(3), authority: LP_FUND });
    expect([site.tokenMint, site.tokenVault, site.authority, site.initialized]).toEqual([mine.mint, mine.vault, mine.authority, mine.initialized]);
    expect([Number(site.openTime), Number(site.endTime), site.emissionsPerSecondX64, site.rewardTotalEmitted, site.rewardClaimed]).toEqual([mine.openTime, mine.endTime, mine.eps, mine.totalEmitted, mine.claimed]);
  });

  it("reads BAYLA as a Token-2022 coin nobody can freeze, with only its name and picture extensions; SOL as a plain token", () => {
    expect(bayla()).toEqual({ program: TOKEN_2022_PROGRAM, decimals: 6, freezeAuthority: null, extensions: [18, 19] });
    expect(decodeMint({ owner: FX.wsolMint.owner, data: Buffer.from(FX.wsolMint.data, "base64") })).toEqual({ program: TOKEN_PROGRAM, decimals: 9, freezeAuthority: null, extensions: [] });
  });

  it("reads the operation account's operators and listed coins, skipping empty places", () => {
    const d = Buffer.alloc(8 + 1 + 32 * 110);
    new PublicKey(LP_FUND).toBuffer().copy(d, 9 + 32 * 3);
    new PublicKey(BAYLA).toBuffer().copy(d, 9 + 320 + 32 * 99);
    expect(decodeOperation(d)).toEqual({ owners: [LP_FUND], whitelist: [BAYLA] });
  });

  it("knows the fix build only by its exact bytes", () => {
    expect(isFixBuild(Buffer.alloc(FIX_BUILD.bytes))).toBe(false);
    expect(isFixBuild(Buffer.alloc(10))).toBe(false);
    // The fix binary, where this machine has the owner's pack: it passes, and any trailing byte fails it.
    const bin = "C:/Users/jimbo/solana-launch-release-2026-09-26/range-pools-fix-upgrade-2026-11/binary-to-deploy/raydium_clmm.fix-d627cf99.mainnet.so";
    if (existsSync(bin)) {
      const so = readFileSync(bin);
      expect(isFixBuild(Buffer.concat([so, Buffer.alloc(150_000)]))).toBe(true);
      expect(isFixBuild(Buffer.concat([so, Buffer.from([1])]))).toBe(false);
    }
  });
});

describe("the maths: the program's own", () => {
  it("2,000,000 BAYLA over 90 days never asks the fund for more than 2,000,000, nor loses more than a raw unit", () => {
    const eps = emissionsFor(2_000_000_000_000n, 90 * DAY);
    const pay = paidIn(eps, 90 * DAY);
    expect(pay <= 2_000_000_000_000n).toBe(true);
    expect(2_000_000_000_000n - pay <= 1n).toBe(true);
    expect(coins(perDay(eps), 6)).toBe("22,222.2222");
  });
  it("asks the fund for what the program charges: rounded UP, as its mul_div_ceil does", () => {
    // initialize_reward.rs and set_reward_params.rs both charge seconds × speed / 2^64, rounded up.
    expect(rust("instructions/initialize_reward.rs")).toMatch(/let reward_amount = U128::from\(param\.end_time - param\.open_time\)\s*\.mul_div_ceil\(/);
    expect(rust("instructions/set_reward_params.rs")).not.toMatch(/mul_div_floor/);
    const Q = 1n << 64n;
    expect(paidIn(Q + 1n, 1)).toBe(2n); // a part of a unit is charged as a whole unit
    expect(paidIn(Q, 10)).toBe(10n); // and an exact amount is charged as it is
    expect(paidIn(3n, 1)).toBe(1n);
  });
  it("reads and writes whole coins without floats", () => {
    expect(parseCoins("2000000", 6)).toBe(2_000_000_000_000n);
    expect(parseCoins("2,000,000.5", 6)).toBe(2_000_000_500_000n);
    expect(() => parseCoins("1.1234567", 6)).toThrow(/6 decimals/);
    expect(() => parseCoins("-5", 6)).toThrow(/whole coins/);
    expect(coins(2_000_000_500_000n, 6)).toBe("2,000,000.5");
  });
});

describe("planning a round: what the chain would refuse is refused first", () => {
  it("a first round of BAYLA on the BAYLA/SOL range pool: 90 days from the start hour, paid in full", () => {
    const p = plan();
    expect(p).toMatchObject({ kind: "start", slot: 0, openTime: FROM, endTime: FROM + 90 * DAY, poolAddress: POOL, mint: BAYLA });
    expect(p.pay).toBe(paidIn(emissionsFor(2_000_000_000_000n, 90 * DAY), 90 * DAY));
  });

  it("waits for the range repair: no operation account, or one that does not name the LP fund", () => {
    expect(() => plan({ operation: null })).toThrow(/no operation account/);
    expect(() => plan({ operation: op([RANGE_ADMIN]) })).toThrow(/not yet named/);
  });

  it("refuses days outside 7 to 90, a start off the hour, and a start the proposal could not reach", () => {
    for (const days of [6, 91, 7.5]) expect(() => plan({ days })).toThrow(/7 to 90 whole days/);
    expect(() => plan({ from: FROM + 60 })).toThrow(/whole UTC hour/);
    const tooSoon = Math.ceil((NOW + 48 * 3600) / 3600) * 3600;
    expect(() => plan({ from: tooSoon })).toThrow(/too soon/);
    expect(plan({ from: tooSoon + 3600 }).kind).toBe("start");
  });

  it("refuses a pool whose LPs could not collect, and coins the program would refuse", () => {
    expect(() => planRound({ ...base(), pool: { ...poolWith(), status: 1 << 3 } })).toThrow(/collecting rewards is switched off/);
    expect(() => plan({ coin: { ...bayla(), extensions: [18, 1] } })).toThrow(/take a fee on every transfer/);
    expect(() => plan({ coin: { ...bayla(), extensions: [12] } })).toThrow(/refuses/);
    expect(() => plan({ coin: { ...bayla(), program: "11111111111111111111111111111111" } })).toThrow(/not a token/);
  });

  it("follows the program's rule for a coin that can be frozen, and for the second place", () => {
    const frozen = plainCoin({ freezeAuthority: W(9) });
    expect(() => plan({ mint: W(5), coin: frozen })).toThrow(/can be frozen/);
    expect(plan({ mint: W(5), coin: frozen, operation: op([LP_FUND], [W(5)]) }).kind).toBe("start");
    // The first place holds a coin that is not the pool's: the second must be one of the pool's.
    const foreignFirst = poolWith(slotOf({ mint: W(5) }));
    expect(() => plan({ pool: foreignFirst, mint: W(6), coin: plainCoin() })).toThrow(/the second must be/);
    expect(plan({ pool: foreignFirst, mint: BAYLA }).slot).toBe(1);
    // The third place: the LP fund is an operator, so any supported coin.
    expect(plan({ pool: poolWith(slotOf({ mint: W(5) }), slotOf({ mint: BAYLA })), mint: W(6), coin: plainCoin() }).slot).toBe(2);
  });

  it("refuses a fourth coin: a place never frees up", () => {
    const full = poolWith(slotOf({ mint: W(5) }), slotOf({ mint: W(6) }), slotOf({ mint: W(7) }));
    expect(() => plan({ pool: full })).toThrow(/already has its 3 reward coins/);
  });

  it("extends a running round at its own speed: the added days only, whenever the proposal runs", () => {
    const running = slotOf({});
    const p = plan({ pool: poolWith(running), days: 30 });
    expect(p).toMatchObject({ kind: "extend", slot: 0, endTime: running.endTime + 30 * DAY, eps: running.eps, was: running.endTime });
    expect(p.pay).toBe(paidIn(running.eps, 30 * DAY));
    // The program then charges (time left) × (rise in speed) + (days added) × speed: no rise, so this.
    expect(p.openTime).toBe(FROM);
    expect(p.endTime > p.openTime).toBe(true);
  });

  it("refuses to touch a round that ends before the proposal could run, or that has not started", () => {
    expect(() => plan({ pool: poolWith(slotOf({ endTime: FROM - 3600 })) })).toThrow(/wait until it ends/);
    expect(() => plan({ pool: poolWith(slotOf({ openTime: NOW + DAY })) })).toThrow(/pays the whole round a second time/);
  });

  it("runs an ended round again with a new amount and dates", () => {
    const p = plan({ pool: poolWith(slotOf({ endTime: NOW - DAY })), amount: 1_000_000n, days: 7 });
    expect(p).toMatchObject({ kind: "restart", slot: 0, openTime: FROM, endTime: FROM + 7 * DAY });
    expect(() => plan({ pool: poolWith(slotOf({ endTime: NOW - DAY })), amount: undefined })).toThrow(/--amount is required/);
  });

  it("leaves alone a reward someone else started", () => {
    expect(() => plan({ pool: poolWith(slotOf({ authority: W(8) })) })).toThrow(/not the LP fund: leave it/);
  });

  function base() {
    return { pool: poolWith(), poolAddress: POOL, mint: BAYLA, coin: bayla(), operation: op(), amount: 1n, days: 7, from: FROM, now: NOW };
  }
});

describe("taking back what nobody earned", () => {
  it("after the end: the reward account less what LPs are owed", () => {
    const pool = poolWith(slotOf({ endTime: NOW - 1, totalEmitted: 900n, claimed: 600n }));
    expect(planReclaim({ pool, mint: BAYLA, now: NOW, inVault: 1_000n })).toEqual({ slot: 0, owed: 300n, left: 700n });
  });
  it("not before the end, and only the LP fund's own", () => {
    expect(() => planReclaim({ pool: poolWith(slotOf({})), mint: BAYLA, now: NOW, inVault: 1n })).toThrow(/runs until/);
    expect(() => planReclaim({ pool: poolWith(slotOf({ endTime: NOW - 1, authority: W(8) })), mint: BAYLA, now: NOW, inVault: 1n })).toThrow(/only its starter/);
    expect(() => planReclaim({ pool: poolWith(), mint: BAYLA, now: NOW, inVault: 1n })).toThrow(/not a reward on this pool/);
  });
});

describe("the LP fund's proposal", () => {
  it("is signed inside by the LP fund alone, and fits Solana's size limit", () => {
    for (const p of [plan(), plan({ pool: poolWith(slotOf({})), days: 30 })]) {
      const ix = roundIx(p, { ammConfig: FX.ammConfig.address, tokenProgram: TOKEN_2022_PROGRAM });
      const { ixs, msg, vault } = createAndProposeIxs({ multisig: new PublicKey(TEAM_MULTISIG), i: 40, vaultIndex: FUNDS.lps.vaultIndex, ixs: [ix], creator: new PublicKey(MEMBER), memo: "LP reward: BAYLA on range pool" });
      expect(vault.toBase58()).toBe(LP_FUND);
      expect(msg.accounts.filter((a) => a.signer).map((a) => a.key.toBase58())).toEqual([LP_FUND]);
      const size = new Transaction({ feePayer: new PublicKey(MEMBER), recentBlockhash: PublicKey.default.toBase58() }).add(...ixs).serialize({ requireAllSignatures: false, verifySignatures: false }).length;
      expect(size).toBeLessThanOrEqual(1232);
    }
  });
  it("starts a new coin with initialize_reward and changes a running one with set_reward_params", () => {
    const start = roundIx(plan(), { ammConfig: FX.ammConfig.address, tokenProgram: TOKEN_2022_PROGRAM });
    const extend = roundIx(plan({ pool: poolWith(slotOf({})), days: 30 }), { ammConfig: FX.ammConfig.address, tokenProgram: TOKEN_2022_PROGRAM });
    const d = (name) => [...createHash("sha256").update(`global:${name}`).digest().subarray(0, 8)];
    expect([...start.data.subarray(0, 8)]).toEqual(d("initialize_reward"));
    expect([...extend.data.subarray(0, 8)]).toEqual(d("set_reward_params"));
  });
});
