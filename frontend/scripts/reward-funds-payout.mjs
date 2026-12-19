#!/usr/bin/env node
// The owner's monthly payout of the public reward funds, after reward-funds-build.mjs has
// written the month's lists. Every command only SIMULATES unless --broadcast is given, and
// only the owner runs it with --broadcast (an agent never sends a fund move).
//
//   status   --period P                      what each list is waiting on, read from the chain
//   create   --period P --keypair FILE       one claim list per coin on Jito's distributor. The
//                                            keypair pays the rent (about 0.006 SOL a list) and
//                                            hands the list to the fund's vault in the same
//                                            transaction, so it keeps no power over it. It also
//                                            makes the treasury's account for a coin paid through
//                                            its own staking pool, if missing.
//   propose  --period P --keypair MEMBER     the multisig proposals that move each coin into its
//                                            list (and each staking pool's own coin into that
//                                            pool's rewards). Both members then approve in the
//                                            Squads app; each can run once the 48 h lock is over.
//            [--allow-high-rate]             also a pool coin that would pay a 4.00x lock over the
//                                            28% line (otherwise it waits in the fund)
//   confirm  --period P [--ladder-signature S]...  marks the month paid once every list holds its
//                                            coins and each staking-pool reward that was proposed
//                                            went in (one --ladder-signature per pool: its step 2)
//   clawback --period P --keypair FILE       after the claw-back date, sends what nobody claimed
//                                            back to the fund it came from (anyone may do this)
//
// Why `create` runs before `propose`, from an ordinary wallet: a list's address comes from
// (coin, version). Created inside a proposal, the version would sit in public for 48 h before
// it ran, and anyone could take that address first and block the payout. Created at once with
// a random version, there is nothing to take; the proposal then only moves coins into a list
// that already exists, and `propose` checks it is exactly the one built before it asks.
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import {
  ATA_PROGRAM,
  FUNDS,
  LADDER_POOLS,
  LADDER_PROGRAM,
  NATIVE_MINT,
  RULES,
  TEAM_MULTISIG,
  TOKEN_PROGRAM,
  TREASURY_VAULT,
} from "../src/lib/rewardFunds/constants.js";
import { classicAta, clawbackIx, decodeDistributor, distributorPda, newDistributorIx, setAdminIx } from "../src/lib/rewardFunds/jito.js";
import { OUT_DIR } from "./reward-funds-build.mjs";
import { createAndProposeIxs, decodeMultisig } from "./lib/squads-vault-tx.mjs";

const pk = (a) => new PublicKey(a);
const u64 = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};

// ── Instruction builders ──────────────────────────────────────────────────────────────────
export const ata = (owner, mint, tokenProgram) =>
  PublicKey.findProgramAddressSync([pk(owner).toBuffer(), pk(tokenProgram).toBuffer(), pk(mint).toBuffer()], pk(ATA_PROGRAM))[0];

/** The associated token program's CreateIdempotent (1): makes `owner`'s account for `mint` if missing. */
export function createAtaIdempotentIx({ payer, owner, mint, tokenProgram }) {
  return new TransactionInstruction({
    programId: pk(ATA_PROGRAM),
    keys: [
      { pubkey: pk(payer), isSigner: true, isWritable: true },
      { pubkey: ata(owner, mint, tokenProgram), isSigner: false, isWritable: true },
      { pubkey: pk(owner), isSigner: false, isWritable: false },
      { pubkey: pk(mint), isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: pk(tokenProgram), isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}

/** TransferChecked (12) on either token program. */
export function transferCheckedIx({ source, mint, destination, owner, amount, decimals, tokenProgram }) {
  return new TransactionInstruction({
    programId: pk(tokenProgram),
    keys: [
      { pubkey: pk(source), isSigner: false, isWritable: true },
      { pubkey: pk(mint), isSigner: false, isWritable: false },
      { pubkey: pk(destination), isSigner: false, isWritable: true },
      { pubkey: pk(owner), isSigner: true, isWritable: false },
    ],
    data: Buffer.concat([Buffer.from([12]), u64(amount), Buffer.from([decimals])]),
  });
}

/** SyncNative (17): a wrapped-SOL account counts the lamports sent straight to it. */
export const syncNativeIx = (account) =>
  new TransactionInstruction({ programId: pk(TOKEN_PROGRAM), keys: [{ pubkey: pk(account), isSigner: false, isWritable: true }], data: Buffer.from([17]) });

/** The staking program's notify_reward(amount, from_budget = 0), signed by the pool's authority. */
export function notifyRewardIx({ authority, pool, mint, funderAta, rewardVault, tokenProgram, amount }) {
  return new TransactionInstruction({
    programId: pk(LADDER_PROGRAM),
    keys: [
      { pubkey: pk(authority), isSigner: true, isWritable: false },
      { pubkey: pk(pool), isSigner: false, isWritable: true },
      { pubkey: pk(mint), isSigner: false, isWritable: false },
      { pubkey: pk(funderAta), isSigner: false, isWritable: true },
      { pubkey: pk(rewardVault), isSigner: false, isWritable: true },
      { pubkey: pk(tokenProgram), isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([Buffer.from("fc334b84df30b1d5", "hex"), u64(amount), u64(0)]),
  });
}

// ── The staking pool's rate rules (bayla-ladder math.rs), for the pools' own-reward route ──
/** The default window, four years; a pool may hold 90 days instead (`rewardsDuration`). */
export const REWARDS_DURATION_SECS = 4n * 365n * 86_400n;
export const PRECISION = 1_000_000_000_000n;
/**
 * The 2026-09-17 operator rule, as the ladder's own reload tool keeps it (bayla-ladder-ops.mjs):
 * in basis points a year for a TOP-RUNG (4.00x) lock at the pool's weight when it is read. Above
 * about 28%, "lock four years, collect, leave early" beats an honest shorter lock. Not a program
 * check (the weight moves in the 48 h before the proposal executes); `propose` holds a coin back
 * above it unless --allow-high-rate is given.
 */
export const TOP_RUNG_YEARLY_LINE_BPS = 2_800n;
const MAX_BOOST_BPS = 40_000n;
const YEAR_SECS = 365n * 86_400n;
export function topRungYearlyBps(rate, totalWeighted) {
  if (totalWeighted === 0n) return null;
  return (rate * YEAR_SECS * MAX_BOOST_BPS) / totalWeighted;
}
const fmtBps = (bps) => `${(Number(bps) / 100).toFixed(2)}%`;
/**
 * Pool (Borsh, bayla-ladder state.rs): mint @10 | token_program @42 | authority @75 |
 * reward_vault @171 | total_weighted u128 @251 | reward_rate u128 @267 | period_finish i64 @283 |
 * last_update_time i64 @291 | rewards_emitted u128 @315 | rewards_paid u128 @331 |
 * rewards_duration i64 @428, from the round-length build (dec0f6e1): 0 means four years, and
 * the build before it keeps those bytes zero, so the same read serves both.
 */
export function decodeLadderPool(d) {
  const b = Buffer.from(d);
  if (b.subarray(0, 8).toString("hex") !== "f19a6d0411b16dbc") throw new Error("not a staking pool");
  const key = (o) => new PublicKey(b.subarray(o, o + 32)).toBase58();
  const u128 = (o) => b.readBigUInt64LE(o) + (b.readBigUInt64LE(o + 8) << 64n);
  return {
    mint: key(10),
    tokenProgram: key(42),
    authority: key(75),
    rewardVault: key(171),
    totalWeighted: u128(251),
    rewardRate: u128(267),
    periodFinish: b.readBigInt64LE(283),
    lastUpdate: b.readBigInt64LE(291),
    emitted: u128(315),
    paid: u128(331),
    rewardsDuration: b.length >= 436 ? b.readBigInt64LE(428) : 0n,
  };
}
/**
 * Whether notify_reward(amount, 0) would pass at time `at` (seconds), given the reward vault's
 * balance now: the rate the program would set, and the smallest amount its rate guard takes
 * then. The program's checks, in its order: a live window's tail fits the pool's length
 * (RewardPeriodNotComplete, round-length build), what is emitted and unpaid stays covered
 * (RewardTooHigh), the rate is above zero, it can pay someone (M-2), and mid-window it may not
 * go down (the rate guard). Two of ours on top: nobody staked means nobody is paid, so the coin
 * waits in the fund as a claim list's would; and a rate above the 28% line waits too, unless
 * `allowHighRate`. Emission up to `at` is estimated at today's rate.
 */
export function ladderReload(pool, amount, at, rewardVault, { allowHighRate = false } = {}) {
  const a = BigInt(amount);
  const t = BigInt(at);
  const windowSecs = pool.rewardsDuration > 0n ? pool.rewardsDuration : REWARDS_DURATION_SECS;
  const live = t < pool.periodFinish;
  const leftover = live ? (pool.periodFinish - t) * pool.rewardRate : 0n;
  const rate = (a + leftover) / windowSecs;
  const minimum = live ? pool.rewardRate * (windowSecs - (pool.periodFinish - t)) : windowSecs;
  const problems = [];
  if (live && pool.periodFinish - t > windowSecs) problems.push("its live reward window is longer than the pool's length (RewardPeriodNotComplete)");
  if (pool.totalWeighted === 0n) problems.push("nobody is staked in it");
  const until = t < pool.periodFinish ? t : pool.periodFinish;
  const emittedThen = pool.emitted + (until > pool.lastUpdate ? (until - pool.lastUpdate) * pool.rewardRate : 0n);
  const owed = emittedThen > pool.paid ? emittedThen - pool.paid : 0n;
  const vaultThen = BigInt(rewardVault) + a;
  const fundable = vaultThen > owed ? vaultThen - owed : 0n;
  if (rate > fundable / windowSecs) problems.push("the reward vault cannot cover the new rate (RewardTooHigh)");
  if (rate === 0n) problems.push("the rate would round to zero");
  if (live && rate < pool.rewardRate) problems.push(`the rate would go down: it needs at least ${minimum} raw by then`);
  if (pool.totalWeighted > 0n && rate * PRECISION < pool.totalWeighted) problems.push("the rate is too small to pay anyone (M-2)");
  const topRungBps = topRungYearlyBps(rate, pool.totalWeighted);
  if (topRungBps !== null && topRungBps > TOP_RUNG_YEARLY_LINE_BPS && !allowHighRate) {
    problems.push(
      `a 4.00x lock would earn ${fmtBps(topRungBps)} a year at today's weight, above the ${fmtBps(TOP_RUNG_YEARLY_LINE_BPS)} line (2026-09-17) ` +
        "where locking four years and leaving early beats an honest lock; --allow-high-rate proposes it anyway",
    );
  }
  return { rate, minimum, topRungBps, ok: problems.length === 0, problems };
}

// ── Plumbing ──────────────────────────────────────────────────────────────────────────────
function arg(name, argv) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}
/** Every value of a flag given more than once. */
function args(name, argv) {
  return argv.flatMap((a, i) => (a === name && argv[i + 1] !== undefined ? [argv[i + 1]] : []));
}
const loadKeypair = (path) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf-8"))));
const manifestPath = (out, period) => join(out, period, "manifest.json");
function loadManifest(out, period) {
  const p = manifestPath(out, period);
  if (!existsSync(p)) throw new Error(`no lists built for ${period} (${p})`);
  return JSON.parse(readFileSync(p, "utf-8"));
}
const saveJson = (path, v) => writeFileSync(path, JSON.stringify(v, null, 1) + "\n");
const claimCoins = (m) =>
  ["stakers", "lps"].flatMap((fund) => m.funds[fund].coins.filter((c) => c.route === "claim").map((c) => ({ fund, coin: c })));
/** The staker fund's coins paid through their own staking pool, each with its pool (LADDER_POOLS). */
function ladderCoins(m) {
  return m.funds.stakers.coins
    .filter((c) => c.route === "ladder")
    .map((coin) => {
      const ref = LADDER_POOLS.find((l) => l.mint === coin.mint);
      if (!ref) throw new Error(`${coin.symbol ?? coin.mint}: built to go into a staking pool's rewards, but no pool takes it that way: stop`);
      return { coin, ref };
    });
}

/**
 * Whether a transaction is this month's notify_reward into this pool: it succeeded, names the
 * pool, the staking program logged NotifyReward, and the pool's reward vault grew by exactly
 * `amount`. Any other staking transaction (a stake, a claim), or another top-up of the same
 * pool (the treasury's own reload of BAYLA is one), is refused.
 */
export function isNotifyInto(tx, ref, amount) {
  if (!tx || !tx.meta || tx.meta.err) return false;
  const msg = tx.transaction.message;
  // Account indexes run over the message's own keys, then the loaded writable, then readonly.
  const keys = [...(msg.staticAccountKeys ?? msg.accountKeys ?? []), ...(tx.meta.loadedAddresses?.writable ?? []), ...(tx.meta.loadedAddresses?.readonly ?? [])].map((k) =>
    typeof k === "string" ? k : (k.pubkey ?? k).toBase58(),
  );
  const logs = tx.meta.logMessages ?? [];
  const at = keys.indexOf(ref.notify.rewardVault);
  const held = (list) => BigInt(list?.find((b) => b.accountIndex === at)?.uiTokenAmount?.amount ?? "0");
  return (
    keys.includes(ref.pool) &&
    at >= 0 &&
    logs.some((l) => l.startsWith(`Program ${LADDER_PROGRAM} invoke`)) &&
    logs.includes("Program log: Instruction: NotifyReward") &&
    held(tx.meta.postTokenBalances) - held(tx.meta.preTokenBalances) === BigInt(amount)
  );
}

async function tokenBalance(conn, address) {
  const v = await conn.getTokenAccountBalance(pk(address), "confirmed").catch(() => null);
  return v ? BigInt(v.value.amount) : null;
}

/** Sign with `signers`, then simulate (default) or send and confirm (--broadcast). */
async function run(conn, label, ixs, signers, broadcast, log) {
  const tx = new Transaction().add(...ixs);
  tx.feePayer = signers[0].publicKey;
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.sign(...signers);
  if (!broadcast) {
    const sim = await conn.simulateTransaction(tx);
    if (sim.value.err) throw new Error(`${label}: the simulation failed ${JSON.stringify(sim.value.err)}\n${(sim.value.logs ?? []).join("\n")}`);
    log(`  ✓ ${label}: simulated (${sim.value.unitsConsumed} CU). Add --broadcast to send.`);
    return null;
  }
  const sig = await conn.sendRawTransaction(tx.serialize(), { preflightCommitment: "confirmed" });
  const res = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (res.value.err) throw new Error(`${label}: landed and failed ${JSON.stringify(res.value.err)} (${sig})`);
  log(`  ✓ ${label}: ${sig}`);
  return sig;
}

/** Check a created list is exactly the one built, before any coin is asked to move into it. */
export function checkDistributor(d, { coin, fund }) {
  const vault = FUNDS[fund].address;
  const want = {
    admin: vault,
    mint: coin.mint,
    root: coin.root,
    maxTotalClaim: BigInt(coin.amount),
    maxNumNodes: BigInt(coin.wallets),
    clawbackReceiver: classicAta(vault, coin.mint).toBase58(),
    clawedBack: false,
  };
  for (const [k, v] of Object.entries(want)) if (d[k] !== v) throw new Error(`list ${coin.distributor}: ${k} is ${d[k]}, built as ${v}`);
}

// ── Commands ──────────────────────────────────────────────────────────────────────────────
async function status({ conn, m, log }) {
  for (const { fund, coin } of claimCoins(m)) {
    if (!coin.distributor) {
      log(`${fund} ${coin.symbol ?? coin.mint}: built, list not created yet`);
      continue;
    }
    const acct = await conn.getAccountInfo(pk(coin.distributor), "confirmed");
    if (!acct) {
      log(`${fund} ${coin.symbol ?? coin.mint}: list ${coin.distributor} NOT FOUND on chain`);
      continue;
    }
    const d = decodeDistributor(acct.data);
    const held = (await tokenBalance(conn, d.tokenVault)) ?? 0n;
    const funded = held + d.totalAmountClaimed >= d.maxTotalClaim || d.clawedBack;
    log(`${fund} ${coin.symbol ?? coin.mint}: ${funded ? "funded" : "waiting for its coins"}, ${d.numNodesClaimed}/${d.maxNumNodes} claimed (${d.totalAmountClaimed}/${d.maxTotalClaim})${d.clawedBack ? ", clawed back" : ""}`);
  }
  for (const { coin: c } of ladderCoins(m)) log(`stakers ${c.symbol}: ${c.amount} raw into its staking pool's own rewards (${c.ladderPaid ? "done" : c.proposed ? `proposed as #${c.proposed.join(" and #")}, not confirmed yet` : "not proposed"})`);
  return 0;
}

export async function create({ conn, m, out, period, payer, broadcast, log }) {
  // The treasury's account for each coin paid through its own staking pool: its notify_reward
  // reads from it, so it must exist before `propose`. Anyone may make it; nothing moves.
  for (const { coin, ref } of ladderCoins(m)) {
    if (coin.ladderPaid) continue;
    if (ata(TREASURY_VAULT, coin.mint, ref.tokenProgram).toBase58() !== ref.notify.treasuryAccount) throw new Error(`the treasury's ${ref.symbol} account is not as recorded: stop`);
    if (await conn.getAccountInfo(pk(ref.notify.treasuryAccount), "confirmed")) continue;
    await run(conn, `treasury's ${ref.symbol} account ${ref.notify.treasuryAccount}`, [createAtaIdempotentIx({ payer: payer.publicKey, owner: TREASURY_VAULT, mint: coin.mint, tokenProgram: ref.tokenProgram })], [payer], broadcast, log);
  }
  const todo = claimCoins(m).filter(({ coin }) => !coin.distributor);
  if (!todo.length) {
    log("every list is already created");
    return 0;
  }
  for (const { fund, coin } of todo) {
    const vault = FUNDS[fund].address;
    const version = randomBytes(8).readBigUInt64LE(0);
    const distributor = distributorPda(coin.mint, version);
    if (await conn.getAccountInfo(distributor, "confirmed")) throw new Error(`list address ${distributor.toBase58()} is taken: run again for a new version`);
    // The chain's clock, not this computer's: Jito refuses a time that is not in the future.
    const now = await conn.getBlockTime(await conn.getSlot("confirmed"));
    if (!now) throw new Error("the chain's time could not be read");
    const clawbackStartTs = now + RULES.clawbackDays * 86_400;
    const ixs = [
      // The claw-back receiver: the fund's own account for this coin (wrapped SOL for SOL).
      createAtaIdempotentIx({ payer: payer.publicKey, owner: vault, mint: coin.mint, tokenProgram: TOKEN_PROGRAM }),
      newDistributorIx({
        version,
        root: coin.root,
        maxTotalClaim: coin.amount,
        maxNumNodes: coin.wallets,
        // No vesting: everything is claimable as soon as the coins are in. Both times must be
        // in the future when this lands (ten minutes' room), and the claw-back a day or more
        // after the end (new_distributor.rs).
        startTs: now + 600,
        endTs: now + 660,
        clawbackStartTs,
        mint: coin.mint,
        clawbackReceiver: classicAta(vault, coin.mint),
        admin: payer.publicKey,
      }),
      setAdminIx({ distributor, admin: payer.publicKey, newAdmin: vault }),
    ];
    const label = `${fund} ${coin.symbol ?? coin.mint}: list of ${coin.wallets} wallets, ${coin.amount} raw`;
    const sig = await run(conn, label, ixs, [payer], broadcast, log);
    if (sig) {
      coin.version = version.toString();
      coin.distributor = distributor.toBase58();
      coin.clawbackStartTs = clawbackStartTs;
      coin.createdBy = sig;
      const listPath = join(out, coin.list);
      const list = JSON.parse(readFileSync(listPath, "utf-8"));
      Object.assign(list, { version: coin.version, distributor: coin.distributor, clawbackStartTs });
      saveJson(listPath, list);
      saveJson(manifestPath(out, period), m);
    }
  }
  if (broadcast) log(`wrote the list addresses into ${manifestPath(out, period)}: commit it so the site can show the claims`);
  return 0;
}

/** The instructions that move one coin from a fund vault into its list. */
async function fundingIxs(conn, { fund, coin }) {
  const vault = FUNDS[fund].address;
  const acct = await conn.getAccountInfo(pk(coin.distributor), "confirmed");
  if (!acct) throw new Error(`list ${coin.distributor} is not on chain: run create first`);
  const d = decodeDistributor(acct.data);
  checkDistributor(d, { coin, fund });
  const already = (await tokenBalance(conn, d.tokenVault)) ?? 0n;
  if (already + d.totalAmountClaimed >= d.maxTotalClaim) return { ixs: [], note: "already holds its coins" };
  const amount = BigInt(coin.amount) - already - d.totalAmountClaimed;
  const ixs = [];
  let left = amount;
  const fromAta = classicAta(vault, coin.mint);
  const inAta = (await tokenBalance(conn, fromAta)) ?? 0n;
  const fromToken = coin.mint === NATIVE_MINT ? (inAta < left ? inAta : left) : left;
  if (coin.mint !== NATIVE_MINT && inAta < left) throw new Error(`${coin.symbol ?? coin.mint}: the fund's account ${fromAta.toBase58()} holds ${inAta}, the list needs ${left}`);
  if (fromToken > 0n) ixs.push(transferCheckedIx({ source: fromAta, mint: coin.mint, destination: d.tokenVault, owner: vault, amount: fromToken, decimals: coin.decimals, tokenProgram: TOKEN_PROGRAM }));
  left -= fromToken;
  if (left > 0n) {
    const lamports = BigInt(await conn.getBalance(pk(vault), "confirmed"));
    if (lamports - RULES.solReserveLamports < left) throw new Error(`SOL: the fund holds ${lamports} lamports, the list needs ${left} more and the vault keeps ${RULES.solReserveLamports}`);
    ixs.push(SystemProgram.transfer({ fromPubkey: pk(vault), toPubkey: pk(d.tokenVault), lamports: left }), syncNativeIx(d.tokenVault));
  }
  return { ixs, note: `${amount} raw into list ${coin.distributor}` };
}

/**
 * A staking pool's own coin, in two vault transactions: vault 1 sends it from its account for
 * the coin to the treasury's, then the treasury, the pool's authority, adds it to the pool's
 * rewards. Both on the coin's own token program (classic SPL or Token-2022, as the pool records).
 */
export function ladderSteps(ref, c, rate) {
  const source = ata(FUNDS.stakers.address, c.mint, ref.tokenProgram);
  return [
    {
      vaultIndex: FUNDS.stakers.vaultIndex,
      ixs: [transferCheckedIx({ source, mint: c.mint, destination: ref.notify.treasuryAccount, owner: FUNDS.stakers.address, amount: c.amount, decimals: c.decimals, tokenProgram: ref.tokenProgram })],
      what: `stakers fund → treasury ${ref.symbol} account: ${c.amount} raw ${ref.symbol} (step 1 of 2)`,
    },
    {
      vaultIndex: 0,
      ixs: [notifyRewardIx({ authority: TREASURY_VAULT, pool: ref.pool, mint: c.mint, funderAta: ref.notify.treasuryAccount, rewardVault: ref.notify.rewardVault, tokenProgram: ref.tokenProgram, amount: c.amount })],
      what: `treasury → ${ref.symbol} staking rewards: ${c.amount} raw (step 2 of 2: execute only after step 1). New rate ${rate} raw/s`,
    },
  ];
}

export async function propose({ conn, m, out, period, member, broadcast, log, allowHighRate = false, now = () => Math.floor(Date.now() / 1000) }) {
  const ms = pk(TEAM_MULTISIG);
  const msAcct = await conn.getAccountInfo(ms, "confirmed");
  const multisig = decodeMultisig(msAcct.data);
  if (!multisig.members.some((x) => x.key === member.publicKey.toBase58())) throw new Error(`${member.publicKey.toBase58()} is not a member of the multisig`);
  let next = multisig.transactionIndex + 1;
  const plans = [];
  for (const fund of ["stakers", "lps"]) {
    const parts = [];
    for (const entry of claimCoins(m).filter((x) => x.fund === fund)) {
      if (!entry.coin.distributor) throw new Error(`${fund} ${entry.coin.symbol ?? entry.coin.mint}: run create first`);
      const f = await fundingIxs(conn, entry);
      if (f.ixs.length) parts.push({ ...f, what: `${entry.coin.symbol ?? entry.coin.mint} ${f.note}` });
      else log(`  ${fund} ${entry.coin.symbol ?? entry.coin.mint}: ${f.note}`);
    }
    // Four coins to a proposal keeps each one's execute under Solana's transaction size.
    for (let i = 0; i < parts.length; i += 4) {
      const chunk = parts.slice(i, i + 4);
      plans.push({ vaultIndex: FUNDS[fund].vaultIndex, ixs: chunk.flatMap((p) => p.ixs), what: `${fund} fund → claim lists: ${chunk.map((p) => p.what).join("; ")}` });
    }
  }
  // A staking pool's own coin: vault 1 sends it to the treasury's account for the coin, then
  // the treasury (the pool's authority) adds it to the pool's rewards. Execute in order. A pool
  // the vault does not hold yet takes nothing: the coin stays in the fund for a later month.
  for (const { coin: c, ref } of ladderCoins(m)) {
    if (c.ladderPaid) continue;
    if (c.proposed) {
      // Never twice: a second pair, executed too, would move this month's amount out of the fund again.
      log(`  stakers ${ref.symbol}: already proposed as #${c.proposed.join(" and #")}`);
      continue;
    }
    const poolAcct = await conn.getAccountInfo(pk(ref.pool), "confirmed");
    if (!poolAcct || poolAcct.owner.toBase58() !== LADDER_PROGRAM) throw new Error(`the ${ref.symbol} staking pool could not be read: stop`);
    const pool = decodeLadderPool(poolAcct.data);
    if (pool.rewardVault !== ref.notify.rewardVault || pool.mint !== c.mint || pool.tokenProgram !== ref.tokenProgram) throw new Error(`the ${ref.symbol} staking pool is not as recorded: stop`);
    if (pool.authority !== TREASURY_VAULT) {
      log(`  stakers ${ref.symbol}: NOT proposed, the treasury vault does not hold its staking pool yet (its authority is ${pool.authority}). It stays in the fund for next month.`);
      continue;
    }
    const funder = await conn.getParsedAccountInfo(pk(ref.notify.treasuryAccount), "confirmed");
    if (!funder.value) throw new Error(`the treasury's ${ref.symbol} account ${ref.notify.treasuryAccount} is not on chain: run create first`);
    const info = funder.value.data?.parsed?.info;
    if (!info || info.owner !== TREASURY_VAULT || info.mint !== c.mint || funder.value.owner.toBase58() !== ref.tokenProgram) throw new Error(`the treasury's ${ref.symbol} account is not as recorded: stop`);
    // Judged three days out: the 48 h lock, and a day to execute both.
    const at = now() + 3 * 86_400;
    const vaultNow = await tokenBalance(conn, ref.notify.rewardVault);
    if (vaultNow === null) throw new Error(`the ${ref.symbol} staking pool's reward vault could not be read: stop`);
    const check = ladderReload(pool, c.amount, at, vaultNow, { allowHighRate });
    if (!check.ok) {
      log(`  stakers ${ref.symbol}: NOT proposed, ${check.problems.join("; ")}. It stays in the fund for next month.`);
      continue;
    }
    log(`  stakers ${ref.symbol}: a 4.00x lock would then earn ${fmtBps(check.topRungBps)} a year at today's weight${check.topRungBps > TOP_RUNG_YEARLY_LINE_BPS ? ` (ABOVE the ${fmtBps(TOP_RUNG_YEARLY_LINE_BPS)} line: --allow-high-rate)` : ""}`);
    plans.push(...ladderSteps(ref, c, check.rate).map((x) => ({ ...x, coin: c })));
  }
  if (!plans.length) {
    log("nothing to propose");
    return 0;
  }
  log(`Proposals to approve in the Squads app (read the number back before every press):`);
  for (const plan of plans) {
    const i = next++;
    const { ixs } = createAndProposeIxs({ multisig: ms, i, vaultIndex: plan.vaultIndex, ixs: plan.ixs, creator: member.publicKey, memo: `reward funds ${m.period}` });
    log(`#${i} (vault ${plan.vaultIndex}): ${plan.what}`);
    const sig = await run(conn, `create proposal #${i}`, ixs, [member], broadcast, log);
    // A pool reward's proposals are written down as each lands, so `confirm` asks that pool,
    // and no other, for its step 2 (a run that stops halfway still records what it made).
    if (sig && plan.coin) {
      plan.coin.proposed = [...(plan.coin.proposed ?? []), i];
      saveJson(manifestPath(out, period), m);
    }
  }
  return 0;
}

export async function confirm({ conn, m, out, period, ladderSignatures = [], log }) {
  const missing = [];
  for (const { fund, coin } of claimCoins(m)) {
    if (!coin.distributor) {
      missing.push(`${fund} ${coin.symbol ?? coin.mint}: no list created`);
      continue;
    }
    const acct = await conn.getAccountInfo(pk(coin.distributor), "confirmed");
    const d = acct ? decodeDistributor(acct.data) : null;
    const held = d ? ((await tokenBalance(conn, d.tokenVault)) ?? 0n) : 0n;
    if (!d || held + d.totalAmountClaimed < d.maxTotalClaim) missing.push(`${fund} ${coin.symbol ?? coin.mint}: its list does not hold its coins yet`);
  }
  // Each pool reward that was proposed needs its executed step 2. One that was never proposed
  // (the vault did not hold the pool, or its rate check failed) stayed in the fund: next month's
  // build reads it again.
  const given = await Promise.all(ladderSignatures.map(async (sig) => ({ sig, tx: await conn.getTransaction(sig, { maxSupportedTransactionVersion: 1, commitment: "confirmed" }) })));
  for (const { coin: c, ref } of ladderCoins(m)) {
    if (c.ladderPaid) continue;
    if (!c.proposed) {
      log(`  ${ref.symbol}: not proposed this month, so it stays in the fund for the next`);
      continue;
    }
    const hit = given.find((g) => isNotifyInto(g.tx, ref, c.amount));
    if (hit) c.ladderPaid = hit.sig;
    else missing.push(`${ref.symbol}: proposed as #${c.proposed.join(" and #")}; pass --ladder-signature with its executed step-2 transaction`);
  }
  if (missing.length) {
    for (const x of missing) log(`  not yet: ${x}`);
    return 1;
  }
  m.paidOut = new Date().toISOString();
  saveJson(manifestPath(out, period), m);
  const ledgerPath = join(out, "ledger.json");
  const ledger = JSON.parse(readFileSync(ledgerPath, "utf-8"));
  if (ledger.pending === period) ledger.pending = null;
  saveJson(ledgerPath, ledger);
  log(`${period} is paid out; the next month can be built`);
  return 0;
}

async function clawback({ conn, m, signer, broadcast, log }) {
  const now = Math.floor(Date.now() / 1000);
  for (const { fund, coin } of claimCoins(m)) {
    if (!coin.distributor) continue;
    const acct = await conn.getAccountInfo(pk(coin.distributor), "confirmed");
    if (!acct) continue;
    const d = decodeDistributor(acct.data);
    if (d.clawedBack || BigInt(now) < d.clawbackStartTs) continue;
    await run(conn, `${fund} ${coin.symbol ?? coin.mint}: claw back to ${d.clawbackReceiver}`, [clawbackIx({ distributor: coin.distributor, mint: coin.mint, receiver: d.clawbackReceiver, signer: signer.publicKey })], [signer], broadcast, log);
  }
  return 0;
}

export async function main({ argv = process.argv.slice(2), log = console.log, error = console.error } = {}) {
  const [command] = argv;
  const period = arg("--period", argv);
  const out = arg("--out", argv) ?? OUT_DIR;
  const broadcast = argv.includes("--broadcast");
  const conn = new Connection(arg("--rpc", argv) ?? "https://api.mainnet-beta.solana.com", "confirmed");
  try {
    if (!period) throw new Error("--period YYYY-MM is required");
    const m = loadManifest(out, period);
    const key = () => {
      const k = arg("--keypair", argv);
      if (!k) throw new Error("--keypair FILE is required");
      return loadKeypair(k);
    };
    if (command === "status") return await status({ conn, m, log });
    if (command === "create") return await create({ conn, m, out, period, payer: key(), broadcast, log });
    if (command === "propose") return await propose({ conn, m, out, period, member: key(), broadcast, log, allowHighRate: argv.includes("--allow-high-rate") });
    if (command === "confirm") return await confirm({ conn, m, out, period, ladderSignatures: args("--ladder-signature", argv), log });
    if (command === "clawback") return await clawback({ conn, m, signer: key(), broadcast, log });
    throw new Error("command is one of: status, create, propose, confirm, clawback");
  } catch (e) {
    error(`stopped: ${e.message}`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().then((code) => process.exit(code));
}
