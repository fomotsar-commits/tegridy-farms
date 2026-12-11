#!/usr/bin/env node
// The owner's monthly payout of the public reward funds, after reward-funds-build.mjs has
// written the month's lists. Every command only SIMULATES unless --broadcast is given, and
// only the owner runs it with --broadcast (an agent never sends a fund move).
//
//   status   --period P                      what each list is waiting on, read from the chain
//   create   --period P --keypair FILE       one claim list per coin on Jito's distributor. The
//                                            keypair pays the rent (about 0.006 SOL a list) and
//                                            hands the list to the fund's vault in the same
//                                            transaction, so it keeps no power over it.
//   propose  --period P --keypair MEMBER     the multisig proposals that move each coin into its
//                                            list (and BAYLA into the BAYLA staking pool). Both
//                                            members then approve in the Squads app; each can
//                                            run once the 48 h lock is over.
//   confirm  --period P [--ladder-signature S]  marks the month paid once every list holds its
//                                            coins (and the BAYLA reward went in)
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
  BAYLA_REWARD_VAULT,
  FUNDS,
  LADDER_POOLS,
  LADDER_PROGRAM,
  NATIVE_MINT,
  RULES,
  TEAM_MULTISIG,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  TREASURY_BAYLA_ACCOUNT,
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

// ── The staking pool's rate rules (bayla-ladder math.rs), for BAYLA's route ───────────────
export const REWARDS_DURATION_SECS = 4n * 365n * 86_400n;
export const PRECISION = 1_000_000_000_000n;
/**
 * Pool (Borsh, bayla-ladder state.rs): mint @10 | authority @75 | reward_vault @171 |
 * total_weighted u128 @251 | reward_rate u128 @267 | period_finish i64 @283 |
 * last_update_time i64 @291 | rewards_emitted u128 @315 | rewards_paid u128 @331.
 */
export function decodeLadderPool(d) {
  const b = Buffer.from(d);
  if (b.subarray(0, 8).toString("hex") !== "f19a6d0411b16dbc") throw new Error("not a staking pool");
  const key = (o) => new PublicKey(b.subarray(o, o + 32)).toBase58();
  const u128 = (o) => b.readBigUInt64LE(o) + (b.readBigUInt64LE(o + 8) << 64n);
  return {
    mint: key(10),
    authority: key(75),
    rewardVault: key(171),
    totalWeighted: u128(251),
    rewardRate: u128(267),
    periodFinish: b.readBigInt64LE(283),
    lastUpdate: b.readBigInt64LE(291),
    emitted: u128(315),
    paid: u128(331),
  };
}
/**
 * Whether notify_reward(amount, 0) would pass at time `at` (seconds), given the reward vault's
 * balance now: the rate the program would set, and the smallest amount its rate guard takes
 * then. The same four checks as the program, in its order: what is emitted and unpaid stays
 * covered (RewardTooHigh), the rate is above zero, it can pay someone (M-2), and mid-window it
 * may not go down (the rate guard). Emission up to `at` is estimated at today's rate.
 */
export function ladderReload(pool, amount, at, rewardVault) {
  const a = BigInt(amount);
  const t = BigInt(at);
  const live = t < pool.periodFinish;
  const leftover = live ? (pool.periodFinish - t) * pool.rewardRate : 0n;
  const rate = (a + leftover) / REWARDS_DURATION_SECS;
  const minimum = live ? pool.rewardRate * (REWARDS_DURATION_SECS - (pool.periodFinish - t)) : REWARDS_DURATION_SECS;
  const problems = [];
  const until = t < pool.periodFinish ? t : pool.periodFinish;
  const emittedThen = pool.emitted + (until > pool.lastUpdate ? (until - pool.lastUpdate) * pool.rewardRate : 0n);
  const owed = emittedThen > pool.paid ? emittedThen - pool.paid : 0n;
  const vaultThen = BigInt(rewardVault) + a;
  const fundable = vaultThen > owed ? vaultThen - owed : 0n;
  if (rate > fundable / REWARDS_DURATION_SECS) problems.push("the reward vault cannot cover the new rate (RewardTooHigh)");
  if (rate === 0n) problems.push("the rate would round to zero");
  if (live && rate < pool.rewardRate) problems.push(`the rate would go down: it needs at least ${minimum} raw by then`);
  if (pool.totalWeighted > 0n && rate * PRECISION < pool.totalWeighted) problems.push("the rate is too small to pay anyone (M-2)");
  return { rate, minimum, ok: problems.length === 0, problems };
}

// ── Plumbing ──────────────────────────────────────────────────────────────────────────────
function arg(name, argv) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}
export const loadKeypair = (path) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf-8"))));
const manifestPath = (out, period) => join(out, period, "manifest.json");
function loadManifest(out, period) {
  const p = manifestPath(out, period);
  if (!existsSync(p)) throw new Error(`no lists built for ${period} (${p})`);
  return JSON.parse(readFileSync(p, "utf-8"));
}
const saveJson = (path, v) => writeFileSync(path, JSON.stringify(v, null, 1) + "\n");
const claimCoins = (m) =>
  ["stakers", "lps"].flatMap((fund) => m.funds[fund].coins.filter((c) => c.route === "claim").map((c) => ({ fund, coin: c })));

async function tokenBalance(conn, address) {
  const v = await conn.getTokenAccountBalance(pk(address), "confirmed").catch(() => null);
  return v ? BigInt(v.value.amount) : null;
}

/** Sign with `signers`, then simulate (default) or send and confirm (--broadcast). */
export async function run(conn, label, ixs, signers, broadcast, log) {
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
  for (const c of m.funds.stakers.coins.filter((x) => x.route === "ladder")) log(`stakers ${c.symbol}: ${c.amount} raw into the staking pool's own rewards (${m.ladderPaid ? "done" : "not confirmed yet"})`);
  return 0;
}

async function create({ conn, m, out, period, payer, broadcast, log }) {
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

async function propose({ conn, m, member, broadcast, log, now = () => Math.floor(Date.now() / 1000) }) {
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
  // BAYLA in the staker fund: vault 1 sends it to the treasury's BAYLA account, then the
  // treasury (the staking pool's authority) adds it to the pool's rewards. Execute in order.
  for (const c of m.funds.stakers.coins.filter((x) => x.route === "ladder")) {
    if (m.ladderPaid) break;
    const ref = LADDER_POOLS.find((l) => l.mint === c.mint);
    const poolAcct = await conn.getAccountInfo(pk(ref.pool), "confirmed");
    const pool = decodeLadderPool(poolAcct.data);
    if (pool.authority !== TREASURY_VAULT || pool.rewardVault !== BAYLA_REWARD_VAULT || pool.mint !== c.mint) throw new Error("the BAYLA staking pool is not as recorded: stop");
    const funder = await conn.getParsedAccountInfo(pk(TREASURY_BAYLA_ACCOUNT), "confirmed");
    const info = funder.value?.data?.parsed?.info;
    if (!info || info.owner !== TREASURY_VAULT || info.mint !== c.mint || funder.value.owner.toBase58() !== TOKEN_2022_PROGRAM) throw new Error("the treasury's BAYLA account is not as recorded: stop");
    // Judged three days out: the 48 h lock, and a day to execute both.
    const at = now() + 3 * 86_400;
    const vaultNow = await tokenBalance(conn, BAYLA_REWARD_VAULT);
    if (vaultNow === null) throw new Error("the BAYLA staking pool's reward vault could not be read: stop");
    const check = ladderReload(pool, c.amount, at, vaultNow);
    if (!check.ok) {
      log(`  stakers BAYLA: NOT proposed, ${check.problems.join("; ")}. It stays in the fund for next month.`);
      continue;
    }
    const source = ata(FUNDS.stakers.address, c.mint, TOKEN_2022_PROGRAM);
    plans.push({
      vaultIndex: FUNDS.stakers.vaultIndex,
      ixs: [transferCheckedIx({ source, mint: c.mint, destination: TREASURY_BAYLA_ACCOUNT, owner: FUNDS.stakers.address, amount: c.amount, decimals: c.decimals, tokenProgram: TOKEN_2022_PROGRAM })],
      what: `stakers fund → treasury BAYLA account: ${c.amount} raw BAYLA (step 1 of 2)`,
    });
    plans.push({
      vaultIndex: 0,
      ixs: [notifyRewardIx({ authority: TREASURY_VAULT, pool: ref.pool, mint: c.mint, funderAta: TREASURY_BAYLA_ACCOUNT, rewardVault: BAYLA_REWARD_VAULT, tokenProgram: TOKEN_2022_PROGRAM, amount: c.amount })],
      what: `treasury → BAYLA staking rewards: ${c.amount} raw (step 2 of 2: execute only after step 1). New rate ${check.rate} raw/s`,
    });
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
    await run(conn, `create proposal #${i}`, ixs, [member], broadcast, log);
  }
  return 0;
}

async function confirm({ conn, m, out, period, ladderSignature, log }) {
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
  const ladder = m.funds.stakers.coins.filter((c) => c.route === "ladder");
  if (ladder.length && !m.ladderPaid) {
    if (!ladderSignature) missing.push("BAYLA: pass --ladder-signature with the executed step-2 transaction, or rebuild without it");
    else {
      const tx = await conn.getTransaction(ladderSignature, { maxSupportedTransactionVersion: 1, commitment: "confirmed" });
      const ok = tx && !tx.meta.err && (tx.meta.logMessages ?? []).some((l) => l.includes(LADDER_PROGRAM));
      if (!ok) missing.push(`BAYLA: ${ladderSignature} is not a successful staking-pool transaction`);
      else m.ladderPaid = ladderSignature;
    }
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
    if (command === "propose") return await propose({ conn, m, member: key(), broadcast, log });
    if (command === "confirm") return await confirm({ conn, m, out, period, ladderSignature: arg("--ladder-signature", argv), log });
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
