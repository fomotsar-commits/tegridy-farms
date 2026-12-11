#!/usr/bin/env node
// LP rewards, dripped every second on a range pool, paid by the LP fund (owner, 2026-12-10:
// "the same way we have the bayla staking set up to be dripped ... i would just have to direct
// the incentives to the correct lp"). Anyone can send coins to the LP fund (vault 2). The owner
// picks the pool, the coin, the amount and the days; this tool writes the LP fund's proposal,
// and the range program does the rest: from the start hour it drips the coin every second to the
// liquidity whose range covers the price, and each LP collects their part with Collect.
//
// Every command only SIMULATES unless --broadcast is given, and only the owner runs it with
// --broadcast (an agent never sends a fund move).
//
//   status  [--pool P]                         what each range pool is dripping, read from the chain
//   start   --pool P --mint M --amount N --days D [--from ISO] --keypair MEMBER
//                                              the LP fund's proposal: a new round of coin M on pool
//                                              P (N whole coins over D days, 7 to 90), or, if M is
//                                              already dripping there, D more days at its own speed
//   reclaim --pool P --mint M --keypair MEMBER  after a round has ended: what nobody earned goes back
//                                              to the LP fund
//
// The range program's rules this follows (solana/tegridy-clmm/programs/amm/src):
// - only the vault (its admin) or an operator the vault names may start a reward; the LP fund is
//   named by the range repair pack, which must have run first (checked here, from the chain);
// - a pool holds at most 3 reward coins, and a coin's place never frees up (it can run again);
// - a round is paid in full, into the pool's own reward account, when its proposal runs;
// - a new round's start must still be ahead when the proposal runs, so the start is put 72 h
//   out by default: 48 h of lock, then a day to run it.
// - while no LP's range covers the price, nothing drips; that part can be taken back after the end.
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { Connection, PublicKey, SystemProgram, Transaction, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { FUNDS, NATIVE_MINT, RULES, TEAM_MULTISIG, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, TREASURY_VAULT, USDC_MINT, USDT_MINT, LADDER_POOLS } from "../src/lib/rewardFunds/constants.js";
import { createAndProposeIxs, decodeMultisig, disc } from "./lib/squads-vault-tx.mjs";
import { ata, loadKeypair, run } from "./reward-funds-payout.mjs";

const pk = (s) => (s instanceof PublicKey ? s : new PublicKey(s));

// ── The range program, as deployed and as it must be before any reward ──────────────────────
export const RANGE_PROGRAM = "7ghzbbmq59QEbdweSzM1ggpeBH1Q2CyxZg4Tr2x8Aso";
export const RANGE_PROGRAMDATA = "5MsddzsfUWfEWixTynrss4MMjnD3dneFFkdm4XpCqMWG";
/** The fix build of 2026-11-03 (#1116): the build under which only the vault and its operators start rewards. */
export const FIX_BUILD = Object.freeze({ bytes: 1_375_384, sha256: "d627cf99d31f402dd0eda993e63a8d3361b7ccf87a0c673b0d4c9fea12738d56" });
export const RANGE_ADMIN = TREASURY_VAULT;
export const LP_FUND = FUNDS.lps.address;
export const OPERATION_ACCOUNT = PublicKey.findProgramAddressSync([Buffer.from("operation")], pk(RANGE_PROGRAM))[0].toBase58();
export const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const RENT_SYSVAR = "SysvarRent111111111111111111111111111111111";
export const POOL_LEN = 1544;
export const REWARD_NUM = 3;
const DAY = 86_400;
const HOUR = 3_600;
export const MIN_DAYS = 7;
export const MAX_DAYS = 90;
const LOCK_SECS = 48 * HOUR;
/** A new round starts this far out unless --from says otherwise: 48 h of lock and a day to run it. */
export const DEFAULT_LEAD_SECS = 72 * HOUR;
const Q64 = 1n << 64n;
/** pool.status bit 3 switches collecting rewards off (POOL_STATUS_BIT.collectReward). */
const COLLECT_REWARD_OFF = 1 << 3;

const KNOWN = new Map([
  [NATIVE_MINT, "SOL"],
  [USDC_MINT, "USDC"],
  [USDT_MINT, "USDT"],
  ...LADDER_POOLS.map((l) => [l.mint, l.symbol]),
]);
/** "BAYLA (7hmV…pump in full)": a coin is always named with its whole address. */
export const coinName = (mint) => `${KNOWN.get(mint) ?? "coin"} (${mint})`;

// ── Reading the chain ────────────────────────────────────────────────────────────────────────
const key = (d, o) => new PublicKey(d.subarray(o, o + 32)).toBase58();
const u128 = (d, o) => d.readBigUInt64LE(o) + (d.readBigUInt64LE(o + 8) << 64n);

/** PoolState (zero-copy, packed): the parts a reward round needs. Offsets: src/lib/solana/clmm/program.ts. */
export function decodeRangePool(d) {
  if (d.length !== POOL_LEN) throw new Error(`not a range pool: ${d.length} bytes`);
  const rewards = [];
  for (let i = 0; i < REWARD_NUM; i++) {
    const o = 397 + i * 169;
    rewards.push({
      state: d[o],
      // The program's RewardInfo::initialized(): a reward place is taken once it names a coin.
      initialized: key(d, o + 57) !== PublicKey.default.toBase58(),
      openTime: Number(d.readBigUInt64LE(o + 1)),
      endTime: Number(d.readBigUInt64LE(o + 9)),
      lastUpdateTime: Number(d.readBigUInt64LE(o + 17)),
      eps: u128(d, o + 25),
      totalEmitted: d.readBigUInt64LE(o + 41),
      claimed: d.readBigUInt64LE(o + 49),
      mint: key(d, o + 57),
      vault: key(d, o + 89),
      authority: key(d, o + 121),
    });
  }
  return { ammConfig: key(d, 9), owner: key(d, 41), mint0: key(d, 73), mint1: key(d, 105), liquidity: u128(d, 237), status: d[389], rewards };
}

/** OperationState: 8-byte discriminator, bump, then 10 operators and 100 listed coins. */
export function decodeOperation(d) {
  const list = (from, n) => Array.from({ length: n }, (_, i) => key(d, from + i * 32)).filter((k) => k !== PublicKey.default.toBase58());
  return { owners: list(9, 10), whitelist: list(9 + 320, 100) };
}

/** A coin's mint account: its token program, decimals, freeze power and Token-2022 extensions. */
export function decodeMint({ owner, data }) {
  const d = Buffer.from(data);
  const freezeAuthority = d.readUInt32LE(46) === 1 ? key(d, 50) : null;
  const extensions = [];
  if (owner === TOKEN_2022_PROGRAM && d.length > 166) {
    for (let o = 166; o + 4 <= d.length; ) {
      const type = d.readUInt16LE(o);
      const len = d.readUInt16LE(o + 2);
      if (type === 0) break;
      extensions.push(type);
      o += 4 + len;
    }
  }
  return { program: owner, decimals: d[44], freezeAuthority, extensions };
}

/** True when the program bytes behind the ProgramData header are the fix build. */
export function isFixBuild(programBytes) {
  const b = Buffer.from(programBytes);
  if (b.length < FIX_BUILD.bytes) return false;
  if (b.subarray(FIX_BUILD.bytes).some((x) => x !== 0)) return false;
  return createHash("sha256").update(b.subarray(0, FIX_BUILD.bytes)).digest("hex") === FIX_BUILD.sha256;
}

export const rewardVaultPda = (pool, mint) =>
  PublicKey.findProgramAddressSync([Buffer.from("pool_reward_vault"), pk(pool).toBuffer(), pk(mint).toBuffer()], pk(RANGE_PROGRAM))[0];

// ── The maths: the program's own, in whole raw units ─────────────────────────────────────────
/** emissions_per_second_x64 for `amount` raw over `seconds`, rounded down so it never asks for more. */
export const emissionsFor = (amount, seconds) => (BigInt(amount) * Q64) / BigInt(seconds);
/** What the program takes from the fund for `seconds` at `eps` (its mul_div_ceil). */
export const paidIn = (eps, seconds) => (BigInt(seconds) * BigInt(eps) + Q64 - 1n) / Q64;
export const perDay = (eps) => (BigInt(eps) * BigInt(DAY)) / Q64;

/** "2,000,000" or "1,234.5": whole coins from raw units, never a float. */
export function coins(raw, decimals) {
  const n = BigInt(raw);
  const base = 10n ** BigInt(decimals);
  const whole = (n / base).toLocaleString("en-US");
  const part = (n % base).toString().padStart(decimals, "0").replace(/0+$/, "").slice(0, 4);
  return part ? `${whole}.${part}` : whole;
}
/** Whole coins typed by the owner ("2000000", "1234.5") to raw units, refusing more decimals than the coin has. */
export function parseCoins(text, decimals) {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(String(text ?? "").replace(/,/g, ""));
  if (!m) throw new Error(`--amount is a number of whole coins, like 2000000 or 1234.5, not "${text}"`);
  const frac = m[2] ?? "";
  if (frac.length > decimals) throw new Error(`this coin has ${decimals} decimals: "${text}" has more`);
  return BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
}
export const when = (secs) => new Date(secs * 1000).toISOString().replace(/:00\.000Z$/, " UTC").replace("T", " ");

// ── Planning: every refusal the chain would make, said before anything is proposed ───────────
/**
 * One round of `mint` on `pool`, as the LP fund would run it. Throws in plain words when the
 * range program would refuse it, or when what it would do is not what the owner asked.
 *   pool       decodeRangePool(...)      coin   decodeMint(...)      operation  decodeOperation(...)
 *   amount     raw units (a new round)   days   whole days           from, now  unix seconds
 */
export function planRound({ pool, poolAddress, mint, coin, operation, amount, days, from, now }) {
  if (!operation) throw new Error("the range program has no operation account yet, so nobody can start a reward: the range repair pack makes it");
  if (!operation.owners.includes(LP_FUND)) throw new Error("the LP fund is not yet named as an operator of the range program: the range repair pack names it");
  if (!Number.isInteger(days) || days < MIN_DAYS || days > MAX_DAYS) throw new Error(`a round lasts ${MIN_DAYS} to ${MAX_DAYS} whole days, not ${days}`);
  if (!Number.isInteger(from) || from % HOUR !== 0) throw new Error("the start must be a whole UTC hour");
  if (from < now + LOCK_SECS + HOUR) throw new Error(`the start (${when(from)}) is too soon: the proposal can only run 48 hours after both approvals, and must run before the start`);
  if (pool.status & COLLECT_REWARD_OFF) throw new Error("collecting rewards is switched off on this pool, so its LPs could not collect: switch it on first");
  if (coin.program !== TOKEN_PROGRAM && coin.program !== TOKEN_2022_PROGRAM) throw new Error(`${coinName(mint)} is not a token`);
  // The program's is_supported_mint: only these Token-2022 extensions. A transfer fee is refused
  // here too: the amount the pool receives would not be the amount sent.
  const odd = coin.extensions.filter((e) => ![18, 19, 10, 25].includes(e));
  if (odd.length) throw new Error(`${coinName(mint)} has Token-2022 features the range program refuses for a reward (or that take a fee on every transfer): ${odd.join(", ")}`);

  const seconds = days * DAY;
  const slot = pool.rewards.findIndex((r) => r.initialized && r.mint === mint);
  if (slot < 0) {
    const free = pool.rewards.findIndex((r) => !r.initialized);
    if (free < 0) throw new Error(`this pool already has its ${REWARD_NUM} reward coins (${pool.rewards.map((r) => coinName(r.mint)).join(", ")}), and a coin's place never frees up: run one of those again instead`);
    const own = mint === pool.mint0 || mint === pool.mint1;
    const listed = operation.whitelist.includes(mint);
    const freezeRule = () => {
      if (!own && !listed && coin.freezeAuthority) throw new Error(`${coinName(mint)} can be frozen by ${coin.freezeAuthority}: the range program takes such a coin as a reward only if it is one of the pool's two coins or the vault lists it`);
    };
    if (free === 0) freezeRule();
    if (free === 1) {
      const first = pool.rewards[0].mint;
      if (first !== pool.mint0 && first !== pool.mint1) {
        if (!own && !listed) throw new Error(`the first reward coin here is not one of the pool's own coins, so the second must be: ${coinName(pool.mint0)} or ${coinName(pool.mint1)} (or a coin the vault lists)`);
      } else freezeRule();
    }
    const raw = BigInt(amount ?? 0);
    if (raw <= 0n) throw new Error("--amount is required for a new round");
    const eps = emissionsFor(raw, seconds);
    if (eps === 0n) throw new Error("that is too little to drip over that many days");
    return { kind: "start", slot: free, openTime: from, endTime: from + seconds, eps, pay: paidIn(eps, seconds), seconds, poolAddress, mint };
  }
  const r = pool.rewards[slot];
  if (r.authority !== LP_FUND && r.authority !== RANGE_ADMIN) {
    // An operator may change any reward; the owner only asked for the LP fund's own.
    throw new Error(`${coinName(mint)} on this pool was started by ${r.authority}, not the LP fund: leave it`);
  }
  if (r.openTime > now) throw new Error(`a round of ${coinName(mint)} is already set to start ${when(r.openTime)}: wait until it has started (changing it before then pays the whole round a second time)`);
  if (r.endTime <= now) {
    const raw = BigInt(amount ?? 0);
    if (raw <= 0n) throw new Error("--amount is required for a new round");
    const eps = emissionsFor(raw, seconds);
    if (eps === 0n) throw new Error("that is too little to drip over that many days");
    return { kind: "restart", slot, openTime: from, endTime: from + seconds, eps, pay: paidIn(eps, seconds), seconds, poolAddress, mint };
  }
  if (r.endTime <= from) throw new Error(`the round of ${coinName(mint)} running now ends ${when(r.endTime)}, before this proposal could run: wait until it ends, then start a new round`);
  // Running: D more days at its own speed. The program charges (time left) × (rise in speed) +
  // (days added) × speed; at the same speed that is the added days only, whenever it runs.
  return { kind: "extend", slot, openTime: from, endTime: r.endTime + seconds, eps: r.eps, pay: paidIn(r.eps, seconds), seconds, poolAddress, mint, was: r.endTime };
}

/** After a round of the LP fund's has ended: what nobody earned, back to the fund. */
export function planReclaim({ pool, mint, now, inVault }) {
  const slot = pool.rewards.findIndex((r) => r.initialized && r.mint === mint);
  if (slot < 0) throw new Error(`${coinName(mint)} is not a reward on this pool`);
  const r = pool.rewards[slot];
  if (r.authority !== LP_FUND) throw new Error(`that reward was started by ${r.authority}, not the LP fund: only its starter can take its leftovers`);
  if (r.endTime > now) throw new Error(`its round runs until ${when(r.endTime)}: leftovers can come back only after that`);
  const owed = r.totalEmitted - r.claimed;
  const left = BigInt(inVault) - owed;
  return { slot, owed, left: left > 0n ? left : 0n };
}

// ── The instructions (account order: the Rust Accounts structs, held by the test) ────────────
const le = (n, bytes) => {
  const b = Buffer.alloc(bytes);
  let v = BigInt(n);
  for (let i = 0; i < bytes; i++) {
    b[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return b;
};
const m = (pubkey, isSigner, isWritable) => ({ pubkey: pk(pubkey), isSigner, isWritable });

export function initializeRewardIx({ funder, funderAta, ammConfig, pool, mint, tokenProgram, openTime, endTime, eps }) {
  return new TransactionInstruction({
    programId: pk(RANGE_PROGRAM),
    data: Buffer.concat([disc("initialize_reward"), le(openTime, 8), le(endTime, 8), le(eps, 16)]),
    keys: [
      m(funder, true, true),
      m(funderAta, false, true),
      m(ammConfig, false, false),
      m(pool, false, true),
      m(OPERATION_ACCOUNT, false, false),
      m(mint, false, false),
      m(rewardVaultPda(pool, mint), false, true),
      m(tokenProgram, false, false),
      m(SystemProgram.programId, false, false),
      m(RENT_SYSVAR, false, false),
    ],
  });
}

export function setRewardParamsIx({ authority, authorityAta, ammConfig, pool, mint, slot, eps, openTime, endTime }) {
  return new TransactionInstruction({
    programId: pk(RANGE_PROGRAM),
    data: Buffer.concat([disc("set_reward_params"), le(slot, 1), le(eps, 16), le(openTime, 8), le(endTime, 8)]),
    keys: [
      m(authority, true, false),
      m(ammConfig, false, false),
      m(pool, false, true),
      m(OPERATION_ACCOUNT, false, false),
      m(TOKEN_PROGRAM, false, false),
      m(TOKEN_2022_PROGRAM, false, false),
      // remaining accounts, read in this order when the round costs anything
      m(rewardVaultPda(pool, mint), false, true),
      m(authorityAta, false, true),
      m(mint, false, false),
    ],
  });
}

export function collectRemainingIx({ funder, funderAta, pool, mint, slot }) {
  return new TransactionInstruction({
    programId: pk(RANGE_PROGRAM),
    data: Buffer.concat([disc("collect_remaining_rewards"), le(slot, 1)]),
    keys: [
      m(funder, true, false),
      m(funderAta, false, true),
      m(pool, false, true),
      m(rewardVaultPda(pool, mint), false, true),
      m(mint, false, false),
      m(TOKEN_PROGRAM, false, false),
      m(TOKEN_2022_PROGRAM, false, false),
      m(MEMO_PROGRAM, false, false),
    ],
  });
}

/** The LP fund's instruction for a planned round. */
export function roundIx(plan, { ammConfig, tokenProgram }) {
  const funderAta = ata(LP_FUND, plan.mint, tokenProgram);
  if (plan.kind === "start") {
    return initializeRewardIx({ funder: LP_FUND, funderAta, ammConfig, pool: plan.poolAddress, mint: plan.mint, tokenProgram, openTime: plan.openTime, endTime: plan.endTime, eps: plan.eps });
  }
  return setRewardParamsIx({ authority: LP_FUND, authorityAta: funderAta, ammConfig, pool: plan.poolAddress, mint: plan.mint, slot: plan.slot, eps: plan.eps, openTime: plan.openTime, endTime: plan.endTime });
}

// ── Talking to the chain ─────────────────────────────────────────────────────────────────────
/** Run `ixs` as the LP fund would inside its proposal: no signatures checked, nothing sent. */
async function simulateAsFund(conn, payer, ixs) {
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  const msg = new TransactionMessage({ payerKey: pk(payer), recentBlockhash: blockhash, instructions: ixs }).compileToLegacyMessage();
  const sim = await conn.simulateTransaction(new VersionedTransaction(msg), { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" });
  return sim.value;
}

/** Stop unless the fix build runs and the LP fund is its operator. Returns the operation account. */
async function rangeReady(conn) {
  const pd = await conn.getAccountInfo(pk(RANGE_PROGRAMDATA), "confirmed");
  if (!pd || !isFixBuild(pd.data.subarray(45))) throw new Error("the range repair is not on chain yet: the range program is still the old build. Run the range repair pack first; nothing here can start a reward before it");
  const op = await conn.getAccountInfo(pk(OPERATION_ACCOUNT), "confirmed");
  return op && op.owner.toBase58() === RANGE_PROGRAM ? decodeOperation(op.data) : null;
}

async function readPool(conn, address) {
  const a = await conn.getAccountInfo(pk(address), "confirmed");
  if (!a || a.owner.toBase58() !== RANGE_PROGRAM) throw new Error(`${address} is not one of our range pools`);
  return decodeRangePool(a.data);
}

async function readCoin(conn, mint) {
  const a = await conn.getAccountInfo(pk(mint), "confirmed");
  if (!a) throw new Error(`${mint} is not a coin on chain`);
  return decodeMint({ owner: a.owner.toBase58(), data: a.data });
}

async function rawBalance(conn, account) {
  const v = await conn.getTokenAccountBalance(pk(account), "confirmed").catch(() => null);
  return v ? BigInt(v.value.amount) : null;
}

const chainNow = async (conn) => (await conn.getBlockTime(await conn.getSlot("confirmed"))) ?? Math.floor(Date.now() / 1000);

function roundWords(pool, plan, coin) {
  const pair = `${KNOWN.get(pool.mint0) ?? "coin"}/${KNOWN.get(pool.mint1) ?? "coin"}`;
  const amount = `${coins(plan.pay, coin.decimals)} ${KNOWN.get(plan.mint) ?? "coins"}`;
  const speed = `about ${coins(perDay(plan.eps), coin.decimals)} a day`;
  if (plan.kind === "extend") return `keeps ${coinName(plan.mint)} dripping on the ${pair} range pool ${plan.poolAddress} for ${plan.seconds / DAY} more days, to ${when(plan.endTime)} (was ${when(plan.was)}), at the same speed (${speed}). It costs the LP fund ${amount}.`;
  return `drips ${amount} of ${coinName(plan.mint)} to the ${pair} range pool ${plan.poolAddress}, every second from ${when(plan.openTime)} to ${when(plan.endTime)} (${plan.seconds / DAY} days, ${speed}), shared by the LPs whose range covers the price.`;
}

async function status({ conn, poolAddress, log }) {
  const now = await chainNow(conn);
  const pools = poolAddress
    ? [{ pubkey: pk(poolAddress), account: await conn.getAccountInfo(pk(poolAddress), "confirmed") }]
    : await conn.getProgramAccounts(pk(RANGE_PROGRAM), { filters: [{ dataSize: POOL_LEN }], commitment: "confirmed" });
  if (!pools.length) log("No range pools.");
  for (const { pubkey, account } of pools) {
    if (!account || account.owner.toBase58() !== RANGE_PROGRAM) throw new Error(`${pubkey.toBase58()} is not one of our range pools`);
    const p = decodeRangePool(account.data);
    log(`Range pool ${pubkey.toBase58()}: ${coinName(p.mint0)} and ${coinName(p.mint1)}${p.status & COLLECT_REWARD_OFF ? " (collecting rewards is switched OFF)" : ""}`);
    const running = p.rewards.filter((r) => r.initialized);
    if (!running.length) log("  No reward has ever run here.");
    for (const r of running) {
      const coin = await readCoin(conn, r.mint);
      const inVault = await rawBalance(conn, r.vault);
      const state = r.openTime > now ? `starts ${when(r.openTime)}` : r.endTime > now ? "dripping now" : `ended ${when(r.endTime)}`;
      const owed = r.totalEmitted - r.claimed;
      log(`  ${coinName(r.mint)}: ${state}; ${when(r.openTime)} to ${when(r.endTime)}, about ${coins(perDay(r.eps), coin.decimals)} a day. Dripped ${coins(r.totalEmitted, coin.decimals)} as of ${when(r.lastUpdateTime)}, collected ${coins(r.claimed, coin.decimals)}, in its reward account ${inVault === null ? "unreadable" : coins(inVault, coin.decimals)}. Started by ${r.authority === LP_FUND ? "the LP fund" : r.authority}.`);
      if (r.endTime <= now && inVault !== null && inVault > owed && r.authority === LP_FUND) log(`    ${coins(inVault - owed, coin.decimals)} nobody earned can go back to the LP fund: run reclaim.`);
    }
  }
  return 0;
}

async function proposeOne({ conn, member, ixs, memo, broadcast, log, describe }) {
  const ms = pk(TEAM_MULTISIG);
  const multisig = decodeMultisig((await conn.getAccountInfo(ms, "confirmed")).data);
  if (!multisig.members.some((x) => x.key === member.publicKey.toBase58())) throw new Error(`${member.publicKey.toBase58()} is not a member of the multisig`);
  const sim = await simulateAsFund(conn, member.publicKey, ixs);
  if (sim.err) throw new Error(`run as the LP fund, it fails: ${JSON.stringify(sim.err)}\n${(sim.logs ?? []).join("\n")}`);
  const i = multisig.transactionIndex + 1;
  const { ixs: create } = createAndProposeIxs({ multisig: ms, i, vaultIndex: FUNDS.lps.vaultIndex, ixs, creator: member.publicKey, memo });
  const size = new Transaction({ feePayer: member.publicKey, recentBlockhash: PublicKey.default.toBase58() }).add(...create).serialize({ requireAllSignatures: false, verifySignatures: false }).length;
  if (size > 1232) throw new Error(`the proposal is ${size} bytes, over Solana's 1,232`);
  log(`Proposal #${i}, from the LP fund: ${describe}`);
  log(`  Run as the LP fund now, it works (${sim.unitsConsumed} compute units).`);
  await run(conn, `create proposal #${i}`, create, [member], broadcast, log);
  return i;
}

async function start({ conn, member, poolAddress, mint, amountText, days, fromText, broadcast, log }) {
  const operation = await rangeReady(conn);
  const pool = await readPool(conn, poolAddress);
  const coin = await readCoin(conn, mint);
  const now = await chainNow(conn);
  const from = fromText ? Date.parse(fromText) / 1000 : Math.ceil((now + DEFAULT_LEAD_SECS) / HOUR) * HOUR;
  if (!Number.isFinite(from)) throw new Error(`--from is a UTC time like 2026-12-20T13:00:00Z, not ${fromText}`);
  const slotNow = pool.rewards.findIndex((r) => r.initialized && r.mint === mint);
  const amount = amountText === undefined ? undefined : parseCoins(amountText, coin.decimals);
  const plan = planRound({ pool, poolAddress, mint, coin, operation, amount, days, from, now });
  if (plan.kind === "extend" && amount !== undefined && amount !== plan.pay) log(`Note: a running round keeps its speed, so ${days} more days cost ${coins(plan.pay, coin.decimals)}, not the --amount given.`);
  // The LP fund must hold the coins, and (for a new coin here) the rent of the pool's reward account.
  const funderAta = ata(LP_FUND, mint, coin.program);
  const held = await rawBalance(conn, funderAta);
  if (held === null || held < plan.pay) throw new Error(`the LP fund holds ${held === null ? "none" : coins(held, coin.decimals)} of ${coinName(mint)}; this round needs ${coins(plan.pay, coin.decimals)}. Send the rest to the LP fund ${LP_FUND} first`);
  if (slotNow < 0) {
    const rent = BigInt(await conn.getMinimumBalanceForRentExemption(coin.program === TOKEN_PROGRAM ? 165 : 170));
    const sol = BigInt(await conn.getBalance(pk(LP_FUND), "confirmed"));
    if (sol < rent + RULES.solReserveLamports) throw new Error(`the LP fund holds ${sol} lamports of SOL; a new reward coin here needs ${rent} for the pool's reward account, and the fund keeps ${RULES.solReserveLamports}. Send it 0.01 SOL first`);
  }
  const ixs = [roundIx(plan, { ammConfig: pool.ammConfig, tokenProgram: coin.program })];
  const i = await proposeOne({ conn, member, ixs, memo: `LP reward: ${KNOWN.get(mint) ?? "coin"} on range pool`, broadcast, log, describe: roundWords(pool, plan, coin) });
  log(`Both members approve #${i}. It can run 48 hours after the second approval, and it must run before ${when(plan.openTime)}: after that the chain refuses it and you make a new one.`);
  log(`Read back "proposal #${i}" before every press.`);
  return 0;
}

async function reclaim({ conn, member, poolAddress, mint, broadcast, log }) {
  await rangeReady(conn);
  const pool = await readPool(conn, poolAddress);
  const coin = await readCoin(conn, mint);
  const now = await chainNow(conn);
  const slot = pool.rewards.findIndex((r) => r.initialized && r.mint === mint);
  const inVault = slot < 0 ? 0n : (await rawBalance(conn, pool.rewards[slot].vault)) ?? 0n;
  const plan = planReclaim({ pool, mint, now, inVault });
  if (plan.left === 0n) {
    log(`Nothing to take back: every ${KNOWN.get(mint) ?? "coin"} in the reward account is owed to LPs.`);
    return 0;
  }
  const ixs = [collectRemainingIx({ funder: LP_FUND, funderAta: ata(LP_FUND, mint, coin.program), pool: poolAddress, mint, slot: plan.slot })];
  const i = await proposeOne({ conn, member, ixs, memo: `LP reward leftovers: ${KNOWN.get(mint) ?? "coin"}`, broadcast, log, describe: `takes back about ${coins(plan.left, coin.decimals)} of ${coinName(mint)} that nobody earned on range pool ${poolAddress}, into the LP fund. What LPs earned (${coins(plan.owed, coin.decimals)}) stays for them.` });
  log(`Both members approve #${i}; it can run 48 hours after the second approval. Read back "proposal #${i}" before every press.`);
  return 0;
}

function arg(name, argv) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

export async function main({ argv = process.argv.slice(2), log = console.log, error = console.error } = {}) {
  const [command] = argv;
  const broadcast = argv.includes("--broadcast");
  const conn = new Connection(arg("--rpc", argv) ?? "https://api.mainnet-beta.solana.com", "confirmed");
  try {
    const member = () => {
      const k = arg("--keypair", argv);
      if (!k) throw new Error("--keypair MEMBER_FILE is required: a member of the multisig opens the proposal");
      return loadKeypair(k);
    };
    const need = (name) => {
      const v = arg(name, argv);
      if (!v) throw new Error(`${name} is required`);
      return v;
    };
    if (command === "status") return await status({ conn, poolAddress: arg("--pool", argv), log });
    if (command === "start") return await start({ conn, member: member(), poolAddress: need("--pool"), mint: need("--mint"), amountText: arg("--amount", argv), days: Number(need("--days")), fromText: arg("--from", argv), broadcast, log });
    if (command === "reclaim") return await reclaim({ conn, member: member(), poolAddress: need("--pool"), mint: need("--mint"), broadcast, log });
    throw new Error("command is one of: status, start, reclaim");
  } catch (e) {
    error(`stopped: ${e.message}`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().then((code) => process.exit(code));
}
