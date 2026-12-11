// GET /api/vault-queue: what the team's vault has queued, and who holds the four Solana programs,
// read from chain for everyone and kept at the edge (roadmap item 20: S9-2, G2-1, G2-2).
//
// The pool pages tell LPs that every vault action waits 48 hours after both keys approve, and
// that the wait is their time to leave. Until this read, nothing on the site showed what was
// waiting. This lists every Squads proposal that can still be approved or carried out, decodes
// what it does from the bytes the vault would sign, and gives its countdown: the approval time
// plus the multisig's time lock, which is the rule Squads itself enforces.
//
// Fail closed. An instruction this file cannot name is shown raw (program, accounts, bytes),
// never hidden and never summarised as harmless. A transaction account it cannot parse is
// "unreadable", never an empty list. A queue read that did not return answers 502 and the edge
// keeps the last good answer, and that 502 still says the vault's rules and the program rows,
// each as read or "not read"; a program row is green only when the live read equals the registry
// (scripts/addresses.json, pinned by the test), and says both values when it does not.
//
// Read only. Nothing here signs, builds or links to anything that could carry a proposal out:
// the words say "queued", never that a change is going to happen.
//
// Cost: one multisig read, one sliced read of the four programs, one read per 100 proposals
// (sent together), one per 100 pending transactions, one zero-byte read per 100 of the accounts
// they would close or upgrade from, and the multisig read again after them: 6 calls today, 15 at
// the MAX_SCAN cap with few pending. Every try of a refresh, every retry included, comes out of
// MAX_TRIES; past it the queue is said as not read, never read at any cost. All
// getMultipleAccounts, no program scan; cached CACHE_MS in the instance and s-maxage at the edge. The whole read keeps to READ_DEADLINE_MS, so the handler answers its own
// 502 well inside the function's limit (vercel.json) and before the browser gives up.
//
// This reader shares its upstreams with /api/solrpc, and so with every swap. A read that failed,
// or was not whole, is the answer for RETRY_AFTER_MS, so a degraded chain is not asked again by
// every visitor; and every refresh, in every instance, takes a token from one budget of
// REFRESHES_PER_MIN a minute, so this reader can never use more than REFRESHES_PER_MIN x
// MAX_TRIES calls a minute of them, whatever its traffic.

import { createHash } from "node:crypto";
import { base58 } from "@scure/base";
import { checkRateLimit, checkGlobalLimit, takeGlobalToken } from "./ratelimit.js";
import { isOriginAllowed, isRequestOriginAllowed } from "./aggregator-proxy.js";
import { readBoundedText } from "./bodycap.js";
import { logSafe } from "./logSafe.js";
import { solanaRpcFetch, solanaRpcUpstreams } from "./solanaUpstreams.js";
import { findProgramAddress } from "./launch-pins.js";
import { VAULT, VENUE_PROGRAMS } from "./venuePrograms.js";

// ── Addresses (whole, never truncated; the test pins each to its registry row) ──────────────

export const SQUADS_PROGRAM = "SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf";
/** addresses.json `squads-multisig`. */
export const MULTISIG = "EVGSnRZFWqjCaWR7z2xKbSXnuddY8upevEQK5HFmj6NK";
/** addresses.json `squads-vault` and the four venue programs: venuePrograms.js, which the trust card reads too. */
export { VAULT, VENUE_PROGRAMS };
/** addresses.json `squads-multisig`.expect. */
export const REGISTRY_MULTISIG = Object.freeze({ threshold: 2, members: 2, timeLock: 172_800, configAuthority: "none" });

const [CP_SWAP, CLMM, LADDER, LAUNCH] = VENUE_PROGRAMS.map((p) => p.program);

/** Accounts a decoded action names in words, by registry row. */
export const KNOWN_ACCOUNTS = Object.freeze({
  [VAULT]: { id: "squads-vault", label: "the team's vault" },
  [MULTISIG]: { id: "squads-multisig", label: "the vault's multisig" },
  CapqvAA9HvERTwzmE26xrtFhMaNcaXXoQUADpBWqWjKy: { id: "cp-swap-amm-config-public-restart", label: "the swap pools' public fee tier" },
  BHMteE8u6LAppswQmFmd2h7hp1fCfWtGahvVJnhRk8jW: { id: "cp-swap-amm-config-restart", label: "the swap pools' launch fee tier" },
  "9makve2QUjz3FpwqHzqioY2DLmiQ73VVtcuYYHnm9kvR": { id: "range-clmm-amm-config-0", label: "range fee tier 0" },
  CYfA3WyMS9Ygx2Z988d5Uk4KsuBRsDZqkqXy9hhroW6Q: { id: "range-clmm-amm-config-1", label: "range fee tier 1" },
  "2sa31zceMSTAAbSu5wfSnNA6sBYzS7r97nvZYaQouEXa": { id: "cpswap-fee-receiver-wsol-ata", label: "the vault's wrapped-SOL fee account" },
  "3gGzyz6cushQWNTAYRj4qJoQJyGcqdctXh98vNwBRvZ6": { id: "squads-vault-usdc-ata", label: "the vault's USDC fee account" },
  GT8LWC8xwwXGE9FatRyMDZccSYBqYNRMZkz2SCdgV6dj: { id: "squads-vault-usdt-ata", label: "the vault's USDT fee account" },
  G2EHPseTXetHbBvvRDs27XQyXfQikXXyxP9uMbsKrbu: { id: "island-workshop-wallet", label: "the island's Workshop" },
  CqcVvaMvesrSKrUSbqBqr9mLjKLJuYqhaXg1gXpR41cg: { id: "tegridy-launch-deployer", label: "the team's deploy key" },
  "7ZvLJKpE5u9Y86RCjnPVXLQhx3LfxFMMZvtkZK9hQfs2": { id: "tegridy-launch-global-restart", label: "the launch program's settings" },
  Bq6jovnQhayMjr5RqsezGMxgmF5851mqFAhX6LrsXTXV: { id: "bayla-ladder-pool", label: "the BAYLA lock ladder" },
  "3yFvfhdRS9WNJEwVec7fgB3KRcKAi7Lo4jUyzzDMPAK1": { id: "bayla-ladder-reward-vault", label: "the BAYLA lock ladder's reward vault" },
  CX24Ti8vamGXAVF2T9bgJj3EfX627Na4tcXbfkaDz1pT: { id: "ladder-pool-bobo", label: "the BOBO lock ladder" },
  "9v2LmXDVxiYV4YeEaUdHg1gVZHpZ1v7KoCF2CCnUMUMM": { id: "ladder-reward-vault-bobo", label: "the BOBO lock ladder's reward vault" },
  "3woT5BZgznYQGvemUQmaKesbUmXJRWxaGUxAYkudSYBn": { id: "ladder-pool-soy", label: "the SOY lock ladder" },
  Hi6cYu7LmJKiyh4Z5agx8tGVtHoyCkHdbLZrLamhTbs7: { id: "ladder-reward-vault-soy", label: "the SOY lock ladder's reward vault" },
  "9LunTnw1r4Xtjb86Cf9UeMTQMREmx3yc61CqzVLyBdGG": { id: "ladder-pool-brainlet", label: "the BRAINLET lock ladder" },
  GZgCXvMXTcMWPXExYhLp9nj1SYcbSvo2MF91ZZuhFMue: { id: "ladder-reward-vault-brainlet", label: "the BRAINLET lock ladder's reward vault" },
  AenisnJhCvL7cPz49T7UHhePvBi1bjhJAfY4bV2t1Hgw: { id: "ladder-pool-rizz", label: "the RIZZ lock ladder" },
  Ebfm8jM6LGaxxUUPKXwN8m5YxGxkUmbC9Yn2b3Wab4eo: { id: "ladder-reward-vault-rizz", label: "the RIZZ lock ladder's reward vault" },
  // The public reward funds (owner, 2026-12-09): the multisig's vaults 1 and 2, named before draft
  // #1465 pays from them, so a top-up reads as a payout to a named address. VAULT_FUNDS says how
  // each is derived; #1465 adds their record rows under these ids.
  DJzJnSdybNQEBmrKJC17zJ4RJ7rHbXoznyrxwrhwDHqk: { id: "squads-vault-stakers-fund", label: "the stakers' reward fund" },
  "9bxWHLtNnfXDU6c6yeGfrgrBwh2jWxFe8tpLpVUqBsMk": { id: "squads-vault-lps-fund", label: "the LPs' reward fund" },
  ...Object.fromEntries(VENUE_PROGRAMS.flatMap((p) => [
    [p.program, { id: p.id, label: `the ${p.name.toLowerCase()}` }],
    [p.programData, { id: p.id.replace(/-program(-restart)?$/, "-programdata$1"), label: `the ${p.name.toLowerCase()}'s code account` }],
  ])),
});

/** The reward funds' vault indexes: each is the multisig's vault PDA at that index (a test derives them). */
export const VAULT_FUNDS = Object.freeze({ "squads-vault-stakers-fund": 1, "squads-vault-lps-fund": 2 });

/**
 * Coins a decoded action names, by ticker, with their decimals (addresses.json): every coin is said
 * with its ticker beside its whole address, and an amount of one in its own units.
 */
const COINS = Object.freeze({
  So11111111111111111111111111111111111111112: { ticker: "wrapped SOL", decimals: 9 },
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { ticker: "USDC", decimals: 6 },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: { ticker: "USDT", decimals: 6 },
  "7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump": { ticker: "BAYLA", decimals: 6 },
  "4nV5gNwwP68zUDat26ySChREqVaQaLudfJBkSgEzpump": { ticker: "BOBO", decimals: 6 },
  "8zsZESzrGoYVi1dVH4QNWXJ2EfW4v287aEGNiDvQpump": { ticker: "SOY", decimals: 6 },
  "4XKGjKaKowFvL5sYwh2AKx72vj9iwC8MNvpL44E9pump": { ticker: "BRAINLET", decimals: 6 },
  "5ad4puH6yDBoeCcrQfwV5s9bxvPnAeWDoYDj3uLyBS8k": { ticker: "RIZZ", decimals: 6 },
});
const coin = (mint) => (COINS[mint] ? `${mint} (${COINS[mint].ticker})` : mint);
/** The coin each of the vault's own token accounts holds (addresses.json): a send from one is said in that coin. */
const ACCOUNT_MINT = Object.freeze({
  "2sa31zceMSTAAbSu5wfSnNA6sBYzS7r97nvZYaQouEXa": "So11111111111111111111111111111111111111112",
  "3gGzyz6cushQWNTAYRj4qJoQJyGcqdctXh98vNwBRvZ6": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  GT8LWC8xwwXGE9FatRyMDZccSYBqYNRMZkz2SCdgV6dj: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
});
/** The coin each lock ladder locks and pays in (addresses.json, its pool's row). */
const LADDER_MINT = Object.freeze({
  Bq6jovnQhayMjr5RqsezGMxgmF5851mqFAhX6LrsXTXV: "7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump",
  CX24Ti8vamGXAVF2T9bgJj3EfX627Na4tcXbfkaDz1pT: "4nV5gNwwP68zUDat26ySChREqVaQaLudfJBkSgEzpump",
  "3woT5BZgznYQGvemUQmaKesbUmXJRWxaGUxAYkudSYBn": "8zsZESzrGoYVi1dVH4QNWXJ2EfW4v287aEGNiDvQpump",
  "9LunTnw1r4Xtjb86Cf9UeMTQMREmx3yc61CqzVLyBdGG": "4XKGjKaKowFvL5sYwh2AKx72vj9iwC8MNvpL44E9pump",
  AenisnJhCvL7cPz49T7UHhePvBi1bjhJAfY4bV2t1Hgw: "5ad4puH6yDBoeCcrQfwV5s9bxvPnAeWDoYDj3uLyBS8k",
});
/**
 * An amount of a coin: in its own units with its ticker when the coin is known here (25,000 USDC),
 * else the chain's base units, with the coin's whole address when there is one.
 */
const amountOf = (amount, mint) =>
  COINS[mint] ? `${units(amount, COINS[mint].decimals)} ${COINS[mint].ticker}` : `${amount.toLocaleString("en-US")} base units${mint ? ` of token ${mint}` : ""}`;

/**
 * A token send's amount, one way: in the coin's own units with its ticker and whole address when the
 * coin is known here ("25,000 USDC (token EPjF…)"); else in the units the instruction states, or
 * the chain's base units, with the coin's whole address when there is one.
 */
function tokenAmount(amount, decimals, mint) {
  if (mint && COINS[mint]) return `${units(amount, decimals ?? COINS[mint].decimals)} ${COINS[mint].ticker} (token ${mint})`;
  if (mint && decimals !== null) return `${units(amount, decimals)} of token ${mint}`;
  return amountOf(amount, mint);
}

const LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";
const SYSTEM = "11111111111111111111111111111111";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const ATA = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const MEMO_V1 = "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo";

const PROGRAM_NAMES = Object.freeze({
  [LOADER]: "Solana's program loader",
  [SYSTEM]: "Solana's system program",
  [TOKEN]: "the token program",
  [TOKEN_2022]: "the Token-2022 program",
  [ATA]: "the token account program",
  [COMPUTE_BUDGET]: "Solana's compute budget",
  [MEMO]: "the memo program",
  [MEMO_V1]: "the memo program",
  [SQUADS_PROGRAM]: "the Squads program",
  ...Object.fromEntries(VENUE_PROGRAMS.map((p) => [p.program, `the ${p.name.toLowerCase()}`])),
});

// ── Cache and limits ────────────────────────────────────────────────────────────────────────

/** How long one instance keeps a good answer. The edge keeps it EDGE_MAX_AGE_SEC on top. */
export const CACHE_MS = 2 * 60_000;
export const EDGE_MAX_AGE_SEC = 180;
export const SWR_SECS = 600;
/** The most proposals read. A vault past this many reads its newest MAX_SCAN and says where it started. */
export const MAX_SCAN = 1000;
/**
 * The whole read, every call and every upstream together. Past it the read gives up and the
 * handler answers 502 itself: well inside the function's 30 s (vercel.json) and before the
 * browser stops waiting (VAULT_QUEUE_TIMEOUT_MS in src/lib/solana/vaultQueue.ts, 15 s).
 */
export const READ_DEADLINE_MS = 10_000;
/**
 * From a request's arrival to its reply, at most: the page gives up at 15 seconds
 * (VAULT_QUEUE_TIMEOUT_MS), so this leaves it three to hear the reply.
 */
export const ANSWER_WITHIN_MS = 12_000;
/** One try at one upstream. A getMultipleAccounts of 100 small accounts answers in well under a second. */
const RPC_TIMEOUT_MS = 5_000;
/** A try with less time than this left is not started: it could not finish. */
const MIN_TRY_MS = 500;
/**
 * The most tries one refresh makes, both parts and every retry together: twice the 15 calls of
 * a read at the MAX_SCAN cap, so one failing upstream still fits.
 */
export const MAX_TRIES = 30;
const CAP_BYTES = 2_000_000;
/**
 * How far behind this server's clock the chain's own clock may be in a read that is shown: finalized
 * answers run a few seconds behind, and the cluster's clock drifts a little. A node further behind is
 * not current, and is not asked for this read again.
 */
export const MAX_CHAIN_LAG_MS = 3 * 60_000;
/** After a read that failed or was not whole, how long this instance answers with it before reading again. */
export const RETRY_AFTER_MS = 30_000;
/**
 * When the refresh budget refuses, the last whole answer is given instead, with its own read time,
 * for as long as the page still draws one as current (vaultQueue.ts STALE_AFTER_SECS): an outage of
 * the shared store is ridden out on what was last read, dated as read.
 */
export const KEEP_LAST_MS = 20 * 60_000;
/** How far the chain's clock may say a slot other than the one the node answered at. */
export const CLOCK_SLOT_SLACK = 150;
/**
 * The most refreshes a minute, every instance together: at most REFRESHES_PER_MIN x MAX_TRIES
 * calls a minute of the upstreams /api/solrpc shares, so swaps keep the rest.
 */
export const REFRESHES_PER_MIN = 6;
/** The route's own limits: per address, and the breaker for everyone (charged only when a read may start). */
export const ROUTE_LIMIT = { limit: 60, windowSec: 60, identifier: "vault-queue" };
export const ROUTE_BREAKER = { limit: 600, windowSec: 60, identifier: "vault-queue" };
const REFRESH_BUDGET = { limit: REFRESHES_PER_MIN, windowSec: 60, identifier: "vault-queue-refresh" };

let cache = null; // { at, ms, answer } or { at, ms, error }
let inflight = null;
let admission = null; // the breaker's charge for the read about to start, shared by every request that waits on it
let slotFloor = 0; // the latest slot this instance has read the vault or the programs at: no later read is used from before it
let lastWhole = null; // the last whole answer: given, with its own age, when the budget refuses a refresh (KEEP_LAST_MS)

/**
 * A reason the reader gives in its own words. Only these reach the 502's `detail`: an upstream's
 * own error (a fetch failure, a body it sent) is said as "the chain could not be read just now".
 */
class ReadError extends Error {}
const own = (message) => new ReadError(message);
export function __resetVaultQueue() {
  cache = null;
  inflight = null;
  admission = null;
  slotFloor = 0;
  lastWhole = null;
}

// ── Bytes ───────────────────────────────────────────────────────────────────────────────────

const accountDisc = (name) => Uint8Array.from(createHash("sha256").update(`account:${name}`).digest().subarray(0, 8));
const ixDisc = (name) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8).toString("hex");
const DISC = Object.freeze({
  multisig: accountDisc("Multisig"),
  proposal: accountDisc("Proposal"),
  vaultTransaction: accountDisc("VaultTransaction"),
  configTransaction: accountDisc("ConfigTransaction"),
  batch: accountDisc("Batch"),
});
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const hex = (b) => Buffer.from(b).toString("hex");

/** A bounds-checked little-endian reader: reading past the end throws, so a short body is never half-decoded. */
class Reader {
  constructor(bytes, at = 0) {
    this.b = bytes;
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.o = at;
  }
  need(n) {
    if (this.o + n > this.b.length) throw new RangeError(`the account ends at byte ${this.b.length}, a field needs ${this.o + n}`);
  }
  u8() { this.need(1); return this.b[this.o++]; }
  u16() { this.need(2); const v = this.dv.getUint16(this.o, true); this.o += 2; return v; }
  u32() { this.need(4); const v = this.dv.getUint32(this.o, true); this.o += 4; return v; }
  u64() { this.need(8); const v = this.dv.getBigUint64(this.o, true); this.o += 8; return v; }
  i64() { this.need(8); const v = this.dv.getBigInt64(this.o, true); this.o += 8; return v; }
  u128() { const lo = this.u64(); const hi = this.u64(); return (hi << 64n) | lo; }
  bool() { const v = this.u8(); if (v > 1) throw new RangeError("a bool that is not 0 or 1"); return v === 1; }
  bytes(n) { this.need(n); const v = this.b.subarray(this.o, this.o + n); this.o += n; return v; }
  key() { return base58.encode(this.bytes(32)); }
  option(read) { const tag = this.u8(); if (tag > 1) throw new RangeError("an option tag that is not 0 or 1"); return tag ? read() : null; }
  /** A Borsh Vec: a u32 count, then the items. The count is checked against what is left. */
  vec(read, minItemBytes = 1) {
    const n = this.u32();
    if (n * minItemBytes > this.b.length - this.o) throw new RangeError(`a list of ${n} cannot fit`);
    return Array.from({ length: n }, read);
  }
  get left() { return this.b.length - this.o; }
}

const isZeroKey = (k) => k === SYSTEM;

// ── Squads v4 accounts ──────────────────────────────────────────────────────────────────────

/** A Squads v4 Multisig's settings, or null when the bytes are not one. */
export function decodeMultisig(bytes) {
  try {
    if (!same(bytes.subarray(0, 8), DISC.multisig)) return null;
    const r = new Reader(bytes, 8);
    r.key(); // create_key
    const authority = r.key();
    const threshold = r.u16();
    const timeLock = r.u32();
    const transactionIndex = Number(r.u64());
    const staleTransactionIndex = Number(r.u64());
    const rentCollector = r.option(() => r.key());
    r.u8(); // bump
    const members = r.vec(() => ({ key: r.key(), permissions: r.u8() }), 33);
    return { threshold, timeLock, transactionIndex, staleTransactionIndex, configAuthority: isZeroKey(authority) ? "none" : authority, rentCollector, members };
  } catch {
    return null;
  }
}

const STATUS = ["draft", "active", "rejected", "approved", "executing", "executed", "cancelled"];

/** A Squads v4 Proposal, or null when the bytes are not one. `timestamp` is unix seconds (null for the old "executing"). */
export function decodeProposal(bytes) {
  try {
    if (!same(bytes.subarray(0, 8), DISC.proposal)) return null;
    const r = new Reader(bytes, 8);
    const multisig = r.key();
    const transactionIndex = Number(r.u64());
    const tag = r.u8();
    if (tag >= STATUS.length) return null;
    const timestamp = tag === 4 ? null : Number(r.i64());
    r.u8(); // bump
    const approved = r.vec(() => r.key(), 32);
    const rejected = r.vec(() => r.key(), 32);
    const cancelled = r.vec(() => r.key(), 32);
    return { multisig, transactionIndex, status: STATUS[tag], timestamp, approved, rejected, cancelled };
  } catch {
    return null;
  }
}

/**
 * The transaction account at a proposal's index, decoded into plain-words actions.
 * { type: 'vault' | 'config' | 'batch' | 'unreadable', actions, why? }
 */
export function decodeTransactionAccount(bytes) {
  const head = bytes.subarray(0, 8);
  try {
    if (same(head, DISC.vaultTransaction)) {
      const r = new Reader(bytes, 8);
      r.key(); // multisig
      r.key(); // creator
      r.u64(); // index
      r.u8(); // bump
      const vaultIndex = r.u8();
      r.u8(); // vault bump
      r.vec(() => r.u8()); // ephemeral signer bumps
      r.u8(); // num_signers
      r.u8(); // num_writable_signers
      r.u8(); // num_writable_non_signers
      const keys = r.vec(() => r.key(), 32);
      const ixs = r.vec(() => ({ programIndex: r.u8(), accountIndexes: Array.from(r.vec(() => r.u8())), data: Uint8Array.from(r.vec(() => r.u8())) }), 9);
      const lookups = r.vec(() => ({ table: r.key(), writable: r.vec(() => r.u8()), readonly: r.vec(() => r.u8()) }), 40);
      if (r.left !== 0) throw new RangeError(`${r.left} bytes after the message`);
      // Squads accepts a message with no instruction. It is said as unreadable, as the page says
      // any transaction it cannot account for, and the rest of the queue is read as usual.
      if (!ixs.length) return { type: "unreadable", actions: [], why: "it holds no instruction" };
      const looked = lookups.reduce((n, l) => n + l.writable.length + l.readonly.length, 0);
      const actions = ixs.map((ix) => {
        const at = (k) => (k < keys.length ? keys[k] : null);
        const programId = at(ix.programIndex);
        const accounts = ix.accountIndexes.map(at);
        if (programId === null || accounts.includes(null)) {
          // An account from an address lookup table: the table is not read here, so the
          // instruction is not decoded. Raw, with the indexes it uses.
          return raw({ programId: programId ?? `lookup #${ix.programIndex - keys.length}`, accounts: accounts.map((a, i) => a ?? `lookup #${ix.accountIndexes[i] - keys.length}`), data: ix.data }, `uses ${looked} accounts from an address lookup table, which this page does not read`);
        }
        return describeInstruction({ programId, accounts, data: ix.data });
      });
      return { type: "vault", vaultIndex, actions };
    }
    if (same(head, DISC.configTransaction)) {
      const r = new Reader(bytes, 8);
      r.key(); // multisig
      r.key(); // creator
      r.u64(); // index
      r.u8(); // bump
      const { actions, unreadable, end } = decodeConfigActions(bytes, r.o);
      if (unreadable) return { type: "config", actions, why: "an action this page does not know stopped the decode" };
      // Read whole, as a vault transaction is: bytes past the last action were not accounted for.
      if (end !== bytes.length) throw new RangeError(`${bytes.length - end} bytes after the actions`);
      return { type: "config", actions };
    }
    if (same(head, DISC.batch)) {
      return { type: "batch", actions: [raw({ programId: SQUADS_PROGRAM, accounts: [], data: bytes.subarray(0, 8) }, "a batch of vault transactions, whose parts this page does not read")] };
    }
    return { type: "unreadable", actions: [], why: `not a Squads transaction account (it starts ${hex(head)})` };
  } catch (e) {
    return { type: "unreadable", actions: [], why: String(e?.message ?? e) };
  }
}

// ── Config actions (the multisig's own rules) ───────────────────────────────────────────────

const PERMISSIONS = [
  [1, "propose"],
  [2, "vote"],
  [4, "carry out"],
];
const permissionWords = (mask) => PERMISSIONS.filter(([bit]) => mask & bit).map(([, w]) => w).join(", ") || "nothing";

/**
 * The config actions of a ConfigTransaction (or of config_transaction_create's arguments),
 * starting at `at` on their Vec's u32 count. Stops at the first action it does not know and
 * says so, because Borsh has no way to skip one. `end` is where the last action it read ended.
 */
export function decodeConfigActions(bytes, at) {
  const r = new Reader(bytes, at);
  const n = r.u32();
  const actions = [];
  for (let i = 0; i < n; i++) {
    const start = r.o;
    const tag = r.u8();
    let a;
    if (tag === 0) a = { tag, newMember: r.key(), permissions: r.u8() };
    else if (tag === 1) a = { tag, oldMember: r.key() };
    else if (tag === 2) a = { tag, newThreshold: r.u16() };
    else if (tag === 3) a = { tag, newTimeLock: r.u32() };
    else if (tag === 4) {
      a = { tag, createKey: r.key(), vaultIndex: r.u8(), mint: r.key(), amount: r.u64(), period: r.u8(), members: r.vec(() => r.key(), 32), destinations: r.vec(() => r.key(), 32) };
    } else if (tag === 5) a = { tag, spendingLimit: r.key() };
    else if (tag === 6) a = { tag, newRentCollector: r.option(() => r.key()) };
    else {
      actions.push(raw({ programId: SQUADS_PROGRAM, accounts: [], data: bytes.subarray(start) }, `a vault rule change this page does not know (kind ${tag})`));
      return { actions, unreadable: true, end: null };
    }
    actions.push(describeConfigAction(a));
  }
  return { actions, unreadable: false, end: r.o };
}

const PERIOD = ["once", "a day", "a week", "a month"];

/** One config action in words. */
export function describeConfigAction(a) {
  const acts = (name, kind, say, accounts = [], paysTo = []) => ({ program: PROGRAM_NAMES[SQUADS_PROGRAM], programId: SQUADS_PROGRAM, name, kind, say, accounts: accounts.map(named), paysTo: paysTo.map(named), dataHex: null, decoded: true, targets: [] });
  switch (a.tag) {
    case 0: return acts("add_member", "keys", `Add ${a.newMember} as a member of the vault's multisig, who can ${permissionWords(a.permissions)}.`, [a.newMember]);
    case 1: return acts("remove_member", "keys", `Remove ${a.oldMember} from the vault's multisig.`, [a.oldMember]);
    case 2: return acts("change_threshold", "keys", `Change how many keys must approve a vault action to ${a.newThreshold} of the members.`);
    case 3: return acts("set_time_lock", "keys", a.newTimeLock === 0 ? "Remove the wait after approval: a change could then run as soon as it is approved." : `Change the wait after approval to ${waitWords(a.newTimeLock)}.`);
    case 4: return acts("add_spending_limit", "keys", `Let ${a.members.join(", ")} spend up to ${a.mint === SYSTEM ? `${sol(a.amount)} SOL` : amountOf(a.amount, a.mint) + (COINS[a.mint] ? ` (token ${a.mint})` : "")} from vault ${a.vaultIndex} ${PERIOD[a.period] ?? `per period ${a.period}`} without a vote${a.destinations.length ? `, only to ${a.destinations.join(", ")}` : ", to any account"}.`, [...a.members, a.mint, ...a.destinations]);
    case 5: return acts("remove_spending_limit", "keys", `Remove the spending limit ${a.spendingLimit}.`, [a.spendingLimit]);
    case 6: return acts("set_rent_collector", "other", a.newRentCollector ? `Send the rent of finished proposals to ${a.newRentCollector}${label(a.newRentCollector)}.` : "Stop collecting the rent of finished proposals.", a.newRentCollector ? [a.newRentCollector] : [], a.newRentCollector ? [a.newRentCollector] : []);
    default: return raw({ programId: SQUADS_PROGRAM, accounts: [], data: new Uint8Array() }, `a vault rule change this page does not know (kind ${a.tag})`);
  }
}

// ── Instructions in plain words ─────────────────────────────────────────────────────────────

/**
 * Names this read found on chain (readOnce): token accounts a named vault owns. Set only while the
 * read decodes its proposals again with them (withNames), so a decode outside a read names nothing more.
 */
let foundNames = null;
const nameOf = (address) => KNOWN_ACCOUNTS[address]?.label ?? foundNames?.get(address) ?? null;
function named(address) {
  const l = nameOf(address);
  return l ? { address, label: l } : { address };
}
const label = (address) => {
  const l = nameOf(address);
  return l ? ` (${l})` : "";
};
function withNames(names, decode) {
  foundNames = names;
  try {
    return decode();
  } finally {
    foundNames = null;
  }
}
const say = (address) => `${address}${label(address)}`;
/** A wait in words, said in hours as the site says its own ("48 hours"): never "2 days" beside it. */
export function waitWords(secs) {
  const plural = (n, unit) => `${n.toLocaleString("en-US")} ${unit}${n === 1 ? "" : "s"}`;
  if (secs === 0) return "no wait";
  if (secs % 3600 === 0) return plural(secs / 3600, "hour");
  if (secs % 60 === 0) return plural(secs / 60, "minute");
  return plural(secs, "second");
}

/** Lamports as SOL, every digit kept, trailing zeros dropped. */
export function sol(lamports) {
  const v = BigInt(lamports);
  const whole = v / 1_000_000_000n;
  const frac = (v % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return `${whole.toLocaleString("en-US")}${frac ? `.${frac}` : ""}`;
}
/** A rate in parts per million, as a percent with every digit kept. */
function ppm(v) {
  const n = BigInt(v);
  const whole = n / 10_000n;
  const frac = (n % 10_000n).toString().padStart(4, "0").replace(/0+$/, "");
  return `${whole}${frac ? `.${frac}` : ""}%`;
}

function raw({ programId, accounts, data }, why) {
  const program = PROGRAM_NAMES[programId] ?? null;
  return {
    program,
    programId,
    name: null,
    kind: "unknown",
    say: `Not decoded: ${why ?? `an instruction to ${program ?? `program ${programId}`} that this page cannot name`}. Its program, accounts and bytes are shown as they are.`,
    accounts: accounts.map((a) => (typeof a === "string" && a.startsWith("lookup") ? { address: a } : named(a))),
    dataHex: hex(data),
    decoded: false,
    paysTo: [],
    targets: [],
  };
}

/** One decoded action. `paysTo`: the accounts it would send money or SOL to, each with its name when this site has one. */
function done(ix, name, kind, words, targets = [], paysTo = []) {
  return { program: PROGRAM_NAMES[ix.programId] ?? null, programId: ix.programId, name, kind, say: words, accounts: ix.accounts.map(named), paysTo: paysTo.map(named), dataHex: hex(ix.data), decoded: true, targets };
}

const programName = (address) => VENUE_PROGRAMS.find((p) => p.program === address)?.name.toLowerCase() ?? null;

function loader(ix) {
  const r = new Reader(ix.data);
  const tag = r.u32();
  const a = ix.accounts;
  if (tag === 3 && a.length >= 7 && r.left === 0) {
    // Upgrade: programdata, program, buffer, spill, rent, clock, authority.
    const name = programName(a[1]);
    return done(ix, "upgrade", "upgrade", `Replace the code of ${name ? `the ${name}, ` : "program "}${a[1]}, with the code in buffer ${a[2]}. The buffer's SOL goes to ${say(a[3])}.`, [a[2]], [a[3]]);
  }
  if ((tag === 4 || tag === 7) && a.length >= 2 && r.left === 0) {
    // SetAuthority (new authority optional as the third account) / SetAuthorityChecked (new authority signs).
    const next = a[2] ?? null;
    const venue = VENUE_PROGRAMS.find((p) => p.programData === a[0]);
    const what = venue ? `the ${venue.name.toLowerCase()}'s code account ` : "";
    return done(ix, "set_authority", "keys", next ? `Hand the upgrade key of ${what}${a[0]} to ${say(next)}.` : `Make ${what}${a[0]} permanent: no one could change its code again.`);
  }
  if (tag === 5 && a.length >= 2 && r.left === 0) {
    // Close: the account, the recipient of its SOL, the authority, and the program when closing one.
    if (a.length >= 4) return done(ix, "close_program", "upgrade", `Close program ${say(a[3])}, deleting its code, and send its SOL to ${say(a[1])}.`, [a[0]], [a[1]]);
    return done(ix, "close", "money", `Close ${a[0]} and send its SOL to ${say(a[1])}.`, [a[0]], [a[1]]);
  }
  if (tag === 6 && r.left === 4 && a.length >= 2) {
    // ExtendProgram: programdata, program, then the system program and payer when it pays.
    const more = r.u32();
    return done(ix, "extend_program", "upgrade", `Make room for ${more.toLocaleString("en-US")} more bytes of code in ${say(a[0])}.`);
  }
  return null;
}

function system(ix) {
  const r = new Reader(ix.data);
  const tag = r.u32();
  if (tag === 2 && r.left === 8 && ix.accounts.length >= 2) {
    const lamports = r.u64();
    return done(ix, "transfer", "money", `Send ${sol(lamports)} SOL from ${say(ix.accounts[0])} to ${say(ix.accounts[1])}.`, [], [ix.accounts[1]]);
  }
  return null;
}

function token(ix) {
  const r = new Reader(ix.data);
  const tag = r.u8();
  const a = ix.accounts;
  // A send is said one way, checked or not (the independent read, 2026-12-11): "Send 25,000 USDC
  // (token EPjF…) from token account … to …".
  if (tag === 3 && r.left === 8 && a.length >= 3) return done(ix, "transfer", "money", `Send ${tokenAmount(r.u64(), null, ACCOUNT_MINT[a[0]])} from token account ${say(a[0])} to ${say(a[1])}.`, [], [a[1]]);
  if (tag === 12 && r.left === 9 && a.length >= 4) {
    const amount = r.u64();
    const decimals = r.u8();
    return done(ix, "transfer_checked", "money", `Send ${tokenAmount(amount, decimals, a[1])} from token account ${say(a[0])} to ${say(a[2])}.`, [], [a[2]]);
  }
  if (tag === 9 && r.left === 0 && a.length >= 3) return done(ix, "close_account", "money", `Close token account ${say(a[0])} and send what it holds in SOL to ${say(a[1])}.`, [a[0]], [a[1]]);
  if (tag === 17 && r.left === 0 && a.length >= 1) return done(ix, "sync_native", "other", `Count the SOL sent to wrapped-SOL account ${say(a[0])}.`);
  if (tag === 6 && a.length >= 2) {
    const kind = r.u8();
    const next = r.option(() => r.key());
    if (r.left !== 0) return null;
    const what = ["minting", "freezing", "ownership", "closing"][kind] ?? `authority ${kind}`;
    return done(ix, "set_authority", "keys", next ? `Hand the ${what} key of token account or mint ${say(a[0])} to ${say(next)}.` : `Remove the ${what} key of ${say(a[0])}.`);
  }
  return null;
}
function units(amount, decimals) {
  const s = amount.toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals) || "0";
  const frac = decimals ? s.slice(-decimals).replace(/0+$/, "") : "";
  return `${BigInt(whole).toLocaleString("en-US")}${frac ? `.${frac}` : ""}`;
}

function ata(ix) {
  const tag = ix.data.length === 0 ? 0 : ix.data[0];
  if ((tag === 0 || tag === 1) && ix.data.length <= 1 && ix.accounts.length >= 4) {
    return done(ix, tag ? "create_token_account_if_missing" : "create_token_account", "other", `Open token account ${ix.accounts[1]} for ${say(ix.accounts[2])}, for token ${coin(ix.accounts[3])}.`);
  }
  return null;
}

function computeBudget(ix) {
  const r = new Reader(ix.data);
  const tag = r.u8();
  if (tag === 2 && r.left === 4) return done(ix, "set_compute_limit", "other", `Allow up to ${r.u32().toLocaleString("en-US")} compute units.`);
  if (tag === 3 && r.left === 8) return done(ix, "set_compute_price", "other", `Pay ${r.u64().toLocaleString("en-US")} micro-lamports per compute unit as a priority fee.`);
  return null;
}

function memo(ix) {
  const text = Buffer.from(ix.data).toString("utf8");
  if (Buffer.from(text, "utf8").length !== ix.data.length) return null;
  // Control characters and the em dash become spaces: the note is someone else's words, said in ours.
  const clean = [...text].map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 0x2014 ? " " : c)).join("");
  return done(ix, "memo", "other", `Write the note "${clean.slice(0, 200)}".`);
}

// The swap pool program's admin calls (solana/tegridy-amm/programs/cp-swap/src/lib.rs). Each pool's
// status bits: deposits (0), withdrawals (1), swaps (2); a set bit switches that one off.
const CP = Object.freeze({
  update_amm_config: ixDisc("update_amm_config"),
  update_pool_status: ixDisc("update_pool_status"),
  create_amm_config: ixDisc("create_amm_config"),
  collect_protocol_fee: ixDisc("collect_protocol_fee"),
  collect_fund_fee: ixDisc("collect_fund_fee"),
  create_permission_pda: ixDisc("create_permission_pda"),
  close_permission_pda: ixDisc("close_permission_pda"),
  create_support_mint_associated: ixDisc("create_support_mint_associated"),
  close_support_mint_associated: ixDisc("close_support_mint_associated"),
  sweep_fees: ixDisc("sweep_fees"),
});
const tierName = (address) => KNOWN_ACCOUNTS[address]?.label ?? `fee tier ${address}`;
const switches = (status, bits) =>
  bits.map(([bit, what]) => `${what} ${status & (1 << bit) ? "off" : "on"}`).join(", ");

function cpSwap(ix) {
  const d = hex(ix.data.subarray(0, 8));
  const r = new Reader(ix.data, 8);
  const a = ix.accounts;
  if (d === CP.update_amm_config && ix.data.length === 17 && a.length >= 2) {
    const param = r.u8();
    const value = r.u64();
    const tier = tierName(a[1]);
    switch (param) {
      case 0: return done(ix, "update_amm_config", "fees", `Set the trade fee on ${tier} to ${ppm(value)} of each swap.`);
      case 1: return done(ix, "update_amm_config", "fees", `Set the venue's share of the trade fee on ${tier} to ${ppm(value)} of that fee.`);
      case 2: return done(ix, "update_amm_config", "fees", `Set the island's share of the trade fee on ${tier} to ${ppm(value)} of that fee.`);
      case 3: return a[2] ? done(ix, "update_amm_config", "keys", `Make ${say(a[2])} the collector of the venue's share on ${tier}.`) : null;
      case 4: return a[2] ? done(ix, "update_amm_config", "keys", `Make ${say(a[2])} the collector of the island's share on ${tier}.`) : null;
      case 5: return done(ix, "update_amm_config", "fees", `Set the fee to open a pool on ${tier} to ${sol(value)} SOL.`);
      case 6: return done(ix, "update_amm_config", "switches", value === 0n ? `Allow opening new pools on ${tier}.` : `Stop new pools being opened on ${tier}.`);
      case 7: return done(ix, "update_amm_config", "fees", `Set the creator fee on ${tier} to ${ppm(value)} of each swap.`);
      case 8: return value <= 1n ? done(ix, "update_amm_config", "switches", `Turn the swap guard ${value === 1n ? "on" : "off"} for ${tier}${value === 1n ? ": swaps sent through another program are refused, unless the keeper signs" : ": another program may send swaps"}.`) : null;
      case 9: return a[2] ? done(ix, "update_amm_config", "keys", isZeroKey(a[2]) ? `Clear the keeper of ${tier}.` : `Name ${say(a[2])} the keeper of ${tier}: the keeper swaps there free of the fees.`) : null;
      default: return null;
    }
  }
  if (d === CP.update_pool_status && ix.data.length === 9 && a.length >= 2) {
    const status = r.u8();
    return done(ix, "update_pool_status", "switches", `Set pool ${a[1]} to: ${switches(status, [[0, "deposits"], [1, "withdrawals"], [2, "swaps"]])}.`);
  }
  if (d === CP.create_amm_config && ix.data.length === 8 + 2 + 40 && a.length >= 2) {
    const index = r.u16();
    const [trade, protocol, fund, openFee, creator] = [r.u64(), r.u64(), r.u64(), r.u64(), r.u64()];
    return done(ix, "create_amm_config", "fees", `Add swap pool fee tier ${index} (${a[1]}): trade fee ${ppm(trade)} of each swap, venue ${ppm(protocol)} and island ${ppm(fund)} of that fee, creator fee ${ppm(creator)}, ${sol(openFee)} SOL to open a pool.`);
  }
  if ((d === CP.collect_protocol_fee || d === CP.collect_fund_fee) && ix.data.length === 24 && a.length >= 10) {
    const who = d === CP.collect_protocol_fee ? "venue's" : "island's";
    return done(ix, d === CP.collect_protocol_fee ? "collect_protocol_fee" : "collect_fund_fee", "money", `Collect the ${who} share of fees from pool ${a[2]} into ${say(a[8])} and ${say(a[9])}.`, [], [a[8], a[9]]);
  }
  if (d === CP.sweep_fees && ix.data.length === 9 && a.length >= 9) {
    // SweepFees in lib.rs: the program's authority, the pool, its config, the two vaults, the two
    // mints, then the collector's two token accounts it pays. Without them it is raw.
    return done(ix, "sweep_fees", "money", `Sweep the ${r.bool() ? "island's" : "venue's"} share of fees from pool ${a[1]} into ${say(a[7])} and ${say(a[8])}.`, [], [a[7], a[8]]);
  }
  if ((d === CP.create_permission_pda || d === CP.close_permission_pda) && ix.data.length === 8 && a.length >= 3) {
    // owner, permission_authority, the permission account (create/close_permission_pda.rs).
    return done(ix, d === CP.create_permission_pda ? "create_permission_pda" : "close_permission_pda", "keys", `${d === CP.create_permission_pda ? "Let" : "Stop letting"} ${say(a[1])} open launch pools on the swap pool program.`);
  }
  if ((d === CP.create_support_mint_associated || d === CP.close_support_mint_associated) && ix.data.length === 8 && a.length >= 3) {
    // owner, token_mint, the support record (create/close_support_mint_associated.rs).
    return done(ix, d === CP.create_support_mint_associated ? "create_support_mint_associated" : "close_support_mint_associated", "other", `${d === CP.create_support_mint_associated ? "Allow" : "Stop allowing"} Token-2022 coin ${coin(a[1])} in swap pools.`);
  }
  return null;
}

// The range pool program's admin calls (solana/tegridy-clmm/programs/amm/src/lib.rs). A pool's status
// bits: opening or adding (0), taking out (1), collecting fees (2), collecting rewards (3), swaps (4),
// limit orders (5); a set bit switches that one off.
const CL = Object.freeze({
  update_amm_config: ixDisc("update_amm_config"),
  update_pool_status: ixDisc("update_pool_status"),
  create_amm_config: ixDisc("create_amm_config"),
  create_operation_account: ixDisc("create_operation_account"),
  update_operation_account: ixDisc("update_operation_account"),
  transfer_reward_owner: ixDisc("transfer_reward_owner"),
  set_reward_params: ixDisc("set_reward_params"),
  collect_remaining_rewards: ixDisc("collect_remaining_rewards"),
  collect_protocol_fee: ixDisc("collect_protocol_fee"),
  collect_fund_fee: ixDisc("collect_fund_fee"),
  create_support_mint_associated: ixDisc("create_support_mint_associated"),
  close_support_mint_associated: ixDisc("close_support_mint_associated"),
});

function clmm(ix) {
  const d = hex(ix.data.subarray(0, 8));
  const r = new Reader(ix.data, 8);
  const a = ix.accounts;
  if (d === CL.update_amm_config && ix.data.length === 13 && a.length >= 2) {
    const param = r.u8();
    const value = r.u32();
    const tier = tierName(a[1]);
    switch (param) {
      case 0: return done(ix, "update_amm_config", "fees", `Set the trade fee on ${tier} to ${ppm(value)} of each swap.`);
      case 1: return done(ix, "update_amm_config", "fees", `Set the venue's share of the trade fee on ${tier} to ${ppm(value)} of that fee.`);
      case 2: return done(ix, "update_amm_config", "fees", `Set the island's share of the trade fee on ${tier} to ${ppm(value)} of that fee.`);
      case 3: return a[2] ? done(ix, "update_amm_config", "keys", `Make ${say(a[2])} the owner of ${tier}.`) : null;
      case 4: return a[2] ? done(ix, "update_amm_config", "keys", `Make ${say(a[2])} the collector of the island's share on ${tier}.`) : null;
      default: return null;
    }
  }
  if (d === CL.update_pool_status && ix.data.length === 9 && a.length >= 2) {
    const status = r.u8();
    return done(ix, "update_pool_status", "switches", `Set range pool ${a[1]} to: ${switches(status, [[0, "adding"], [1, "taking out"], [2, "collecting fees"], [3, "collecting rewards"], [4, "swaps"], [5, "limit orders"]])}.`);
  }
  if (d === CL.create_amm_config && ix.data.length === 8 + 2 + 2 + 12 && a.length >= 2) {
    const [index, spacing, trade, protocol, fund] = [r.u16(), r.u16(), r.u32(), r.u32(), r.u32()];
    return done(ix, "create_amm_config", "fees", `Add range fee tier ${index} (${a[1]}): tick spacing ${spacing}, trade fee ${ppm(trade)} of each swap, venue ${ppm(protocol)} and island ${ppm(fund)} of that fee.`);
  }
  if (d === CL.update_operation_account && a.length >= 2) {
    const param = r.u8();
    const keys = r.vec(() => r.key(), 32);
    if (r.left !== 0) return null;
    const what = ["Add", "Remove", "Add", "Remove"][param];
    const role = param < 2 ? "an operator who can start pool rewards" : "a coin allowed as a reward";
    return what ? done(ix, "update_operation_account", "keys", `${what} ${keys.join(", ")} as ${role}.`) : null;
  }
  if (d === CL.create_operation_account) return done(ix, "create_operation_account", "other", "Open the range pool program's operator list.");
  // Each call below names the account at its place in the program's own account list.
  if (d === CL.transfer_reward_owner && ix.data.length === 40 && a.length >= 2) {
    // authority, pool_state (transfer_reward_owner.rs).
    return done(ix, "transfer_reward_owner", "keys", `Hand the rewards of range pool ${a[1]} to ${say(r.key())}.`);
  }
  if (d === CL.set_reward_params && ix.data.length === 8 + 1 + 16 + 16 && a.length >= 3) {
    // authority, amm_config, pool_state (set_reward_params.rs).
    const [index, rate, open, end] = [r.u8(), r.u128(), r.u64(), r.u64()];
    return done(ix, "set_reward_params", "money", `Change reward ${index} of range pool ${a[2]}: ${rate} per second (x64), from ${new Date(Number(open) * 1000).toISOString()} to ${new Date(Number(end) * 1000).toISOString()}.`);
  }
  if (d === CL.collect_remaining_rewards && ix.data.length === 9 && a.length >= 3) {
    // reward_funder, funder_token_account, pool_state (collect_remaining_rewards.rs).
    return done(ix, "collect_remaining_rewards", "money", `Take back the unearned rewards of range pool ${a[2]} into ${say(a[1])}.`, [], [a[1]]);
  }
  if ((d === CL.collect_protocol_fee || d === CL.collect_fund_fee) && ix.data.length === 24 && a.length >= 9) {
    // owner, pool_state, amm_config, the two vaults, the two mints, then the two recipient accounts
    // (collect_protocol_fee.rs, collect_fund_fee.rs).
    return done(ix, d === CL.collect_protocol_fee ? "collect_protocol_fee" : "collect_fund_fee", "money", `Collect the ${d === CL.collect_protocol_fee ? "venue's" : "island's"} share of fees from range pool ${a[1]} into ${say(a[7])} and ${say(a[8])}.`, [], [a[7], a[8]]);
  }
  if ((d === CL.create_support_mint_associated || d === CL.close_support_mint_associated) && ix.data.length === 8 && a.length >= 3) {
    // owner, token_mint, the support record (create/close_support_mint_associated.rs).
    return done(ix, d === CL.create_support_mint_associated ? "create_support_mint_associated" : "close_support_mint_associated", "other", `${d === CL.create_support_mint_associated ? "Allow" : "Stop allowing"} Token-2022 coin ${coin(a[1])} in range pools.`);
  }
  return null;
}

// The lock ladder's admin calls (solana/tegridy-amm/idl/bayla_ladder.json).
const LD = Object.freeze({
  propose_authority: ixDisc("propose_authority"),
  accept_authority: ixDisc("accept_authority"),
  propose_cap_raise: ixDisc("propose_cap_raise"),
  execute_cap_raise: ixDisc("execute_cap_raise"),
  cancel_cap_raise: ixDisc("cancel_cap_raise"),
  raise_wallet_cap: ixDisc("raise_wallet_cap"),
  declare_degraded: ixDisc("declare_degraded"),
  notify_reward: ixDisc("notify_reward"),
  initialize_pool: ixDisc("initialize_pool"),
  sweep_orphaned_penalty: ixDisc("sweep_orphaned_penalty"),
});

// Where each call keeps the pool in its account list: second, after the key that signs, unless
// nothing signs for it (first) or it is being opened (payer, mint, then the pool).
const LADDER_POOL_AT = Object.freeze({ [LD.execute_cap_raise]: 0, [LD.sweep_orphaned_penalty]: 0, [LD.initialize_pool]: 2 });

function ladder(ix) {
  const d = hex(ix.data.subarray(0, 8));
  const at = LADDER_POOL_AT[d] ?? 1;
  if (ix.accounts.length <= at) return null;
  const pool = ix.accounts[at];
  const len = ix.data.length;
  const r = new Reader(ix.data, 8);
  if (d === LD.propose_authority && len === 40) return done(ix, "propose_authority", "keys", `Offer the keys of lock ladder ${pool} to ${say(r.key())}.`);
  if (d === LD.accept_authority && len === 8) return done(ix, "accept_authority", "keys", `Take the keys of lock ladder ${pool}.`);
  if (d === LD.propose_cap_raise && len === 16) return done(ix, "propose_cap_raise", "other", `Propose raising lock ladder ${say(pool)}'s deposit cap to ${amountOf(r.u64(), LADDER_MINT[pool])}.`);
  if (d === LD.execute_cap_raise && len === 8) return done(ix, "apply_cap_raise", "other", `Apply the proposed deposit cap raise on lock ladder ${pool}.`);
  if (d === LD.cancel_cap_raise && len === 8) return done(ix, "cancel_cap_raise", "other", `Drop the proposed deposit cap raise on lock ladder ${pool}.`);
  if (d === LD.raise_wallet_cap && len === 16) return done(ix, "raise_wallet_cap", "other", `Raise how much one wallet may lock in ladder ${say(pool)} to ${amountOf(r.u64(), LADDER_MINT[pool])}.`);
  if (d === LD.declare_degraded && len === 8) return done(ix, "declare_degraded", "switches", `Declare lock ladder ${pool} degraded: locks may leave early without the usual cost.`);
  if (d === LD.notify_reward && len === 24 && ix.accounts.length >= 5) {
    // NotifyReward in lib.rs: authority, pool, mint, the funder's account, then the reward vault the
    // amount goes to. An amount of 0 only schedules what the budget already holds: it pays no one.
    const [amount, fromBudget] = [r.u64(), r.u64()];
    const [mint, vault] = [ix.accounts[2], ix.accounts[4]];
    return done(ix, "notify_reward", "money", `Pay ${amountOf(amount, mint)} of rewards into lock ladder ${say(pool)}${amount > 0n ? `, to its reward vault ${say(vault)}` : ""} (${amountOf(fromBudget, mint)} from its budget).`, [], amount > 0n ? [vault] : []);
  }
  if (d === LD.initialize_pool && len === 8 + 1 + 24) return done(ix, "initialize_pool", "other", `Open a new lock ladder ${pool}.`);
  if (d === LD.sweep_orphaned_penalty && len === 8) return done(ix, "sweep_orphaned_penalty", "money", `Move lock ladder ${pool}'s unclaimed early-exit penalties to its rewards.`);
  return null;
}

// The launch program's settings call (solana/tegridy-amm/idl/tegridy_launch.json).
const LAUNCH_UPDATE = ixDisc("update_global");
function launch(ix) {
  if (hex(ix.data.subarray(0, 8)) !== LAUNCH_UPDATE) return null;
  const r = new Reader(ix.data, 8);
  const parts = [];
  let kind = "other";
  const opt = (read, words, k) => {
    const v = r.option(read);
    if (v !== null) {
      parts.push(words(v));
      if (k === "switches" || (k === "keys" && kind !== "switches") || (k === "fees" && kind === "other")) kind = k;
    }
  };
  opt(() => r.u64(), (v) => `trade fee ${v} bps`, "fees");
  opt(() => r.u64(), (v) => `graduation target ${sol(v)} SOL`);
  opt(() => r.bool(), (v) => (v ? "launches paused" : "launches resumed"), "switches");
  opt(() => r.key(), (v) => `new settings key ${say(v)}`, "keys");
  opt(() => r.key(), (v) => `fees paid to ${say(v)}`, "keys");
  opt(() => r.u64(), (v) => `migration reserve ${sol(v)} SOL`);
  opt(() => r.key(), (v) => `graduations go to program ${say(v)}`, "keys");
  opt(() => r.key(), (v) => `graduations use fee tier ${say(v)}`);
  opt(() => r.u64(), (v) => `starting virtual SOL ${sol(v)}`);
  opt(() => r.u64(), (v) => `creator's share of the fee ${v} bps`, "fees");
  opt(() => r.u64(), (v) => `platform reserve ${v} bps`, "fees");
  if (r.left !== 0) return null;
  return done(ix, "update_global", kind, `Change the launch program's settings: ${parts.join("; ") || "nothing"}.`);
}

const DECODERS = Object.freeze({
  [LOADER]: loader,
  [SYSTEM]: system,
  [TOKEN]: token,
  [TOKEN_2022]: token,
  [ATA]: ata,
  [COMPUTE_BUDGET]: computeBudget,
  [MEMO]: memo,
  [MEMO_V1]: memo,
  [CP_SWAP]: cpSwap,
  [CLMM]: clmm,
  [LADDER]: ladder,
  [LAUNCH]: launch,
});

/** One instruction the vault would sign, in plain words; raw when it cannot be named. */
export function describeInstruction(ix) {
  const decode = DECODERS[ix.programId];
  if (decode) {
    try {
      const a = decode(ix);
      if (a) return a;
    } catch {
      // Bytes that do not fit the shape: raw, below.
    }
  }
  return raw(ix);
}

// ── The live read ───────────────────────────────────────────────────────────────────────────

/** JSON-RPC's "minimum context slot has not been reached": this node is behind the read. */
const BEHIND = -32016;
// "Node is unhealthy": that node failing, not the chain's answer. The next upstream is asked.
const UNHEALTHY = -32005;
const NODE_FAILING = new Set([BEHIND, UNHEALTHY]);

/**
 * One JSON-RPC call inside the read's one deadline (`deps.deadline` on `deps.now`'s clock).
 *
 * solanaRpcFetch moves to the next upstream when one cannot answer. Here, three more rules,
 * this read's only (the shared helper is unchanged for its other callers):
 *   - an upstream that failed once in this part of the read (the programs, or the queue: each
 *     part keeps its own `deps.failed`) is not asked again in that part, so a hung provider
 *     costs each part one timeout, not one per call, and failing one part never fails the other;
 *   - a 200 whose body is not a readable answer is a failed try, so the next upstream is asked,
 *     and so is one whose answer does not fit what was asked (`misfit` says why, null when it
 *     fits): the check is inside the retry, so a wrong answer costs one try, never the read;
 *   - so is a node that says it is behind the slot this read asked for (minContextSlot): its
 *     "this account does not exist" could be an account it has not seen yet.
 * Any other JSON-RPC error is the chain's own answer: another node would say the same.
 */
async function rpc(method, params, deps, misfit) {
  const all = solanaRpcUpstreams(deps.env);
  let failure = null;
  for (;;) {
    if (deps.stop) throw deps.stop; // another call of this part failed: the part is not read
    const left = deps.deadline - deps.now();
    if (left < MIN_TRY_MS) throw own(`the read ran out of time${failure ? ` (${failure.message})` : ""}`);
    const urls = all.filter((u) => !deps.failed.has(u));
    if (!urls.length) throw failure ?? own("no Solana RPC upstream could answer");
    const res = await solanaRpcFetch(
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        // A redirect is that upstream failing: followed, it would send this POST on without a try.
        redirect: "manual",
      },
      { fetchImpl: deps.fetchImpl, urls, timeoutMs: Math.min(RPC_TIMEOUT_MS, left), budgetMs: left, now: deps.now, onSkip: (i) => deps.failed.add(urls[i - 1]) },
    );
    let parsed = null;
    if (res.ok) {
      try {
        const { text, truncated } = await readBoundedText(res, CAP_BYTES);
        if (!truncated) parsed = JSON.parse(text);
      } catch {
        parsed = null; // a body cut off or not JSON: this try failed
      }
    } else {
      res.body?.cancel?.().catch(() => {});
    }
    const code = parsed?.error?.code;
    if (parsed?.error && !NODE_FAILING.has(code)) throw own(`the chain answered an error${Number.isSafeInteger(code) ? ` (${code})` : ""}`);
    const result = parsed?.result;
    const why = result && typeof result === "object" ? misfit(result) : null;
    if (result && typeof result === "object" && why === null) return result;
    failure = own(!res.ok ? `the chain answered HTTP ${res.status}` : parsed?.error ? (code === BEHIND ? "the node was behind the read" : "the node said it is unhealthy") : (why ?? "the chain's answer could not be read"));
    deps.failed.add(urls[(res.upstream ?? urls.length) - 1]);
  }
}

const FINAL = Object.freeze({ encoding: "base64", commitment: "finalized" });
const bodyOf = (v) => (v && Array.isArray(v.data) && v.data[1] === "base64" ? Uint8Array.from(Buffer.from(v.data[0], "base64")) : null);
/** A read that depends on an earlier one is answered from that read's slot or later, never earlier. */
const after = (slot) => (slot > 0 ? { minContextSlot: slot } : {});

/**
 * The chain's own clock, read in the same call as what it vouches for: a node answers from its own
 * slot, so a node stuck far behind answers with an old clock. Clock sysvar: slot, epoch start,
 * epoch, leader epoch, then unix_timestamp (i64 at 32).
 */
export const CLOCK = "SysvarC1ock11111111111111111111111111111111";
const SYSVAR_OWNER = "Sysvar1111111111111111111111111111111111111";
/** The slot the chain's clock says it is from (u64 at 0), or null. */
export function clockSlotOf(entry) {
  const b = entry && entry.owner === SYSVAR_OWNER ? bodyOf(entry) : null;
  if (!b || b.length < 40) return null;
  const slot = Number(new DataView(b.buffer, b.byteOffset).getBigUint64(0, true));
  return Number.isSafeInteger(slot) && slot > 0 ? slot : null;
}
export function chainMsOf(entry) {
  const b = entry && entry.owner === SYSVAR_OWNER ? bodyOf(entry) : null;
  if (!b || b.length < 40) return null;
  const secs = Number(new DataView(b.buffer, b.byteOffset).getBigInt64(32, true));
  return Number.isSafeInteger(secs) && secs > 0 ? secs * 1000 : null;
}
/**
 * A call that carries the clock is answered only by a node whose clock is within MAX_CHAIN_LAG_MS
 * of this server's: an older answer is a misfit, and the next upstream is asked. None current, and
 * the part is not read: a match is never shown green from a node far behind.
 */
function clockMisfit(r, batch, deps) {
  const i = batch.indexOf(CLOCK);
  if (i < 0) return null;
  const chainMs = chainMsOf(r.value[i]);
  if (chainMs === null) return "the chain's clock could not be read with the answer";
  if (chainMs < deps.now() - MAX_CHAIN_LAG_MS) return "the node's answer was more than three minutes old";
  // A clock from the future, or from a slot other than the answer's, vouches for nothing: an answer
  // that says a slot far ahead would otherwise raise this instance's floor past every node (slotFloor).
  if (chainMs > deps.now() + MAX_CHAIN_LAG_MS) return "the node's clock was more than three minutes ahead";
  const clockSlot = clockSlotOf(r.value[i]);
  if (clockSlot === null || Math.abs(clockSlot - r.context.slot) > CLOCK_SLOT_SLACK) return "the chain's clock was not from the slot the node answered at";
  return null;
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
/** One entry of a base64 getMultipleAccounts answer: null (no account), or its owner, executable flag and data. */
const isAccount = (v) =>
  v === null ||
  (typeof v === "object" && !Array.isArray(v) && typeof v.owner === "string" && typeof v.executable === "boolean" &&
    Array.isArray(v.data) && v.data.length === 2 && v.data[1] === "base64" && typeof v.data[0] === "string" && BASE64.test(v.data[0]));

/**
 * Why an answer to getMultipleAccounts does not fit the call (`n` keys, answered at slot `min` or
 * later), or null when it fits. A node that answers 200 with any of these is that node failing.
 */
function accountsMisfit(r, n, min = 0) {
  if (!Array.isArray(r.value)) return "the chain's answer could not be read";
  if (r.value.length !== n) return "the chain answered for a different list of accounts";
  const slot = r.context?.slot;
  if (!Number.isSafeInteger(slot) || slot <= 0) return "the chain's answer did not say its slot";
  if (slot < min) return "the node was behind the read";
  if (!r.value.every(isAccount)) return "the chain's answer held an entry that is not an account in base64";
  return null;
}

/**
 * getMultipleAccounts, 100 keys a call, the calls sent together and settled together. A call
 * that fails stops its part from starting another try (`deps.stop`), and this waits for the
 * calls sent with it, so nothing a failed read started is still running when it settles.
 */
async function accounts(keys, deps, extra = {}) {
  const batches = [];
  for (let i = 0; i < keys.length; i += 100) batches.push(keys.slice(i, i + 100));
  const settled = await Promise.allSettled(
    batches.map((batch) =>
      rpc("getMultipleAccounts", [batch, { ...FINAL, ...extra }], deps, (r) => accountsMisfit(r, batch.length, extra.minContextSlot) ?? clockMisfit(r, batch, deps)).catch((e) => {
        deps.stop ??= e;
        throw e;
      }),
    ),
  );
  const failed = settled.find((x) => x.status === "rejected");
  if (failed) throw failed.reason;
  const answers = settled.map((x) => x.value);
  const slots = answers.map((r) => r.context.slot);
  // Each call answers at its own slot: `firstSlot` and `slot` are the earliest and the latest.
  return { value: answers.flatMap((r) => r.value), slot: Math.max(0, ...slots), firstSlot: slots.length ? Math.min(...slots) : 0 };
}

const u64le = (n) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(n), true);
  return b;
};
const enc = (s) => new TextEncoder().encode(s);
export const transactionAddress = (i) => findProgramAddress([enc("multisig"), base58.decode(MULTISIG), enc("transaction"), u64le(i)], SQUADS_PROGRAM);
export const proposalAddress = (i) => findProgramAddress([enc("multisig"), base58.decode(MULTISIG), enc("transaction"), u64le(i), enc("proposal")], SQUADS_PROGRAM);

const OPEN = new Set(["draft", "active", "approved", "executing"]);

/** The vaults whose token accounts are named by owner: the team's vault (0) and the reward funds (1, 2). */
const NAMED_VAULTS = Object.freeze([VAULT, ...Object.entries(KNOWN_ACCOUNTS).filter(([, k]) => k.id in VAULT_FUNDS).map(([a]) => a)]);
/** "the LPs' reward fund's USDC account": a token account by its owner and its coin. */
const tokenAccountName = (owner, mint) => `${KNOWN_ACCOUNTS[owner].label}'s ${COINS[mint] ? COINS[mint].ticker : `token ${mint}`} account`;

/**
 * Token-2022 account extensions that hand nothing to anyone: the fees its coin withholds (2), an owner
 * that cannot change (7), a memo asked of what comes in (8), a guard on what its owner signs (11), a
 * coin that cannot move (13), its coin's hook mark (15) and pause mark (27). Any other, and any the
 * page does not know, and the account is not named.
 */
const PLAIN_EXTENSIONS = new Set([2, 7, 8, 11, 13, 15, 27]);
/** A Token-2022 account's extensions (type and length, two bytes each, from 166), every one plain. */
function plainExtensions(b) {
  for (let i = 166; i + 4 <= b.length; ) {
    const type = b[i] | (b[i + 1] << 8);
    if (type === 0) return true; // the rest is unused, as the program reads it
    const end = i + 4 + (b[i + 2] | (b[i + 3] << 8));
    if (!PLAIN_EXTENSIONS.has(type) || end > b.length) return false;
    i = end;
  }
  return true;
}

/**
 * A plain token account of a named vault, named; else null. Named only when nothing in it lets anyone
 * but its owner move what is sent there (the fifth independent read, 2026-12-11: a list of known
 * traps missed one, so this is a list of what is allowed). SPL token account: mint (0..32), owner
 * (32..64), delegate at 72 (a u32 tag, 1 when set, then the key at 76..108), state at 108 (1 open),
 * is_native at 109 (a u32 tag), close authority at 129 (a u32 tag, then the key at 133..165), 165
 * bytes. Named only when it is open (not frozen), has no delegate (a delegate spends without the
 * owner, and from a wrapped-SOL account it spends the SOL itself), and no one but a named vault may
 * close it (closing sends its SOL wherever the closer says). A Token-2022 one may be longer, typed 2
 * at 165, with plain extensions only; its multisig (355 bytes) is never an account.
 */
export function vaultTokenAccountName(entry) {
  const b = entry && (entry.owner === TOKEN || entry.owner === TOKEN_2022) ? bodyOf(entry) : null;
  if (!b) return null;
  const longer = entry.owner === TOKEN_2022 && b.length > 165 && b.length !== 355 && b[165] === 2 && plainExtensions(b);
  if (b.length !== 165 && !longer) return null;
  const tag = (at) => new DataView(b.buffer, b.byteOffset + at, 4).getUint32(0, true);
  if (b[108] !== 1 || tag(72) !== 0 || tag(109) > 1) return null;
  const closer = tag(129);
  if (closer !== 0 && (closer !== 1 || !NAMED_VAULTS.includes(base58.encode(b.subarray(133, 165))))) return null;
  const owner = base58.encode(b.subarray(32, 64));
  return NAMED_VAULTS.includes(owner) ? tokenAccountName(owner, base58.encode(b.subarray(0, 32))) : null;
}

/**
 * Not opened yet: no account there, or only SOL someone sent to the address (the System program's,
 * with no data). The token-account program opens such an address as it does an empty one, so SOL sent
 * there first changes nothing (the fifth independent read, 2026-12-11: 1 lamport read a fund's own
 * opening as unnamed).
 */
const notOpened = (v) => v === null || (v.owner === SYSTEM && bodyOf(v)?.length === 0);

/** The one address the token-account program opens for `wallet`'s `mint` under `tokenProgram`. */
const associatedAccount = (wallet, tokenProgram, mint) => findProgramAddress([base58.decode(wallet), base58.decode(tokenProgram), base58.decode(mint)], ATA);

/**
 * Token accounts one transaction opens for a named vault, named, for that transaction's own payments
 * only: there the opening runs first or the whole transaction fails. An opening is believed only for
 * the address the token-account program would derive for that vault and coin, the rule the program
 * itself enforces. An opening in one proposal never names a payment in another: it may never run,
 * while the payment does (the fourth independent read and CodeRabbit, 2026-12-11).
 */
function openedForVaults(t) {
  const found = new Map();
  for (const a of t.actions) {
    if (a.programId !== ATA || !/^create_token_account/.test(a.name)) continue;
    const [, account, wallet, mint, , tokenProgram] = a.accounts.map((x) => x.address);
    if (!NAMED_VAULTS.includes(wallet) || (tokenProgram !== TOKEN && tokenProgram !== TOKEN_2022) || !mint) continue;
    if (associatedAccount(wallet, tokenProgram, mint) === account) found.set(account, tokenAccountName(wallet, mint));
  }
  return found;
}

/** What the payees' read leaves of the read's deadline, and of its tries: the check that ends the read needs them. */
const NAMING_LEAVES_MS = 2_000;
const NAMING_LEAVES_TRIES = 3;
/**
 * The payees' accounts, read apart from the rest of the queue's read, with its own list of failing
 * upstreams (each upstream is asked once at most, so three tries at most), so a failure here never
 * stops the queue's part. It leaves the read's last NAMING_LEAVES_MS and its last NAMING_LEAVES_TRIES
 * tries (one for each upstream) to the check that ends it (CodeRabbit, 2026-12-11).
 */
function namingRead(keys, deps, slot) {
  const deadline = deps.deadline - NAMING_LEAVES_MS;
  if (deadline - deps.now() < MIN_TRY_MS) return Promise.reject(own("no time was left to name the payees"));
  const fetchImpl = (url, init) => (deps.triesLeft() > NAMING_LEAVES_TRIES ? deps.fetchImpl(url, init) : Promise.reject(own("the read's last tries are the closing check's")));
  return accounts(keys, { ...deps, fetchImpl, deadline, failed: new Set(deps.failed), stop: null }, after(slot));
}

/**
 * One venue program's row: the live read beside the registry's, green only when they agree.
 *
 * The code account read is the one the registry names. Its upgrade key and deploy slot are said
 * as this program's only when the program points at it; otherwise they are not read (null, and
 * `upgrade_authority_read: false`). `upgrade_authority: null` with `upgrade_authority_read: true`
 * is a code account that says it has no key: no one can change the code.
 */
function programRow(p, program, data) {
  const problems = [];
  let cut = false;
  let executable = false;
  let pointsHere = false;
  if (program === null) problems.push(`program ${p.program} does not exist`);
  else {
    executable = program.executable === true;
    const b = bodyOf(program);
    if (!executable) problems.push("the program account is not executable");
    if (program.owner !== LOADER) problems.push(`the program is owned by ${program.owner}, not the upgradeable loader`);
    // Bytes too short to hold a tag are a node's cut answer, not the chain's: not read (a later read
    // may give them whole). A tag that says something else is the chain's answer, and a difference.
    if (!b || b.length < 4) {
      problems.push("the program account could not be read");
      cut = true;
    } else if (new DataView(b.buffer, b.byteOffset).getUint32(0, true) !== 2) problems.push("the program account does not point at a code account");
    else if (b.length < 36) {
      problems.push("the program account could not be read whole");
      cut = true;
    } else if (base58.encode(b.subarray(4, 36)) !== p.programData) problems.push(`Its code account is ${base58.encode(b.subarray(4, 36))}. Our record says ${p.programData}.`);
    else pointsHere = program.owner === LOADER;
  }
  let upgradeAuthority = null;
  let keyRead = false;
  let keyUnreadable = false;
  let lastDeploySlot = null;
  if (pointsHere) {
    const b = data === null ? null : bodyOf(data);
    if (data === null) problems.push(`code account ${p.programData} does not exist`);
    // Its header is trusted only from an account the loader owns: any other could say anything.
    else if (data.owner !== LOADER) problems.push(`its code account is owned by ${data.owner}, not the upgradeable loader`);
    else if (!b || b.length < 4) {
      problems.push("the code account could not be read");
      cut = true;
    } else if (new DataView(b.buffer, b.byteOffset).getUint32(0, true) !== 3) problems.push("the code account is not a program data account");
    else if (b.length < 13) {
      problems.push("the code account could not be read whole");
      cut = true;
    } else {
      lastDeploySlot = Number(new DataView(b.buffer, b.byteOffset).getBigUint64(4, true));
      if (b[12] === 1 && b.length >= 45) [upgradeAuthority, keyRead] = [base58.encode(b.subarray(13, 45)), true];
      else if (b[12] === 0) keyRead = true;
      else {
        problems.push("the upgrade key could not be read");
        keyUnreadable = true;
      }
      if (keyRead && upgradeAuthority !== p.upgradeAuthority) {
        problems.push(upgradeAuthority ? `Its upgrade key is ${upgradeAuthority}. Our record says ${p.upgradeAuthority}.` : `It has no upgrade key. Our record says ${p.upgradeAuthority}.`);
      }
    }
  }
  return {
    id: p.id,
    name: p.name,
    program: p.program,
    program_data: p.programData,
    read: true,
    is_program: executable,
    upgrade_authority: upgradeAuthority,
    upgrade_authority_read: keyRead,
    registry_upgrade_authority: p.upgradeAuthority,
    last_deploy_slot: lastDeploySlot,
    matches_registry: problems.length === 0,
    // Each its own line on the card: said as a sentence, with a capital and a full stop.
    problems: problems.map((x) => x[0].toUpperCase() + x.slice(1) + (x.endsWith(".") ? "" : ".")),
    // Read, but not all of it: an upgrade key whose bytes did not decode. Shown as it is, and the
    // answer is not kept as a whole one (isWhole): a later read may decode it.
    complete: !keyUnreadable && !cut,
  };
}

/** A venue program the read could not reach: every value it would state is null, so the row is never green. */
export function notReadRow(p) {
  return {
    id: p.id,
    name: p.name,
    program: p.program,
    program_data: p.programData,
    read: false,
    is_program: false,
    upgrade_authority: null,
    upgrade_authority_read: false,
    registry_upgrade_authority: p.upgradeAuthority,
    last_deploy_slot: null,
    matches_registry: false,
    problems: [],
    complete: false,
  };
}

/** The vault's multisig when it was not read: every rule it would state is null, so it is never green. */
export function notReadMultisig() {
  return {
    address: MULTISIG,
    vault: VAULT,
    read: false,
    threshold: null,
    members: null,
    time_lock_secs: null,
    config_authority: null,
    transaction_index: null,
    stale_transaction_index: null,
    matches_registry: false,
    problems: [],
    read_slot: null,
    checked_at_end: false,
  };
}

/**
 * The programs and the queue are read side by side from the start, inside the read's one
 * deadline, and one failing never takes the other's answer with it. Each part keeps its own
 * list of upstreams that failed it, so a provider that fails the programs read is still asked
 * for the queue. A queue read that fails throws with the program rows (`programs`) and the
 * vault's own rules (`multisig`) on the error: the rules as read when the multisig was read,
 * each "not read" when it was not. A programs read that fails leaves each row "not read"
 * beside the queue.
 */
async function readOnce({ fetchImpl, env, nowMs, answerBy = Infinity }) {
  const deadline = Math.min(nowMs() + READ_DEADLINE_MS, answerBy);
  let tries = MAX_TRIES;
  const letGo = new Set(); // bodies being let go (a skipped upstream's, a failed try's)
  const part = () => {
    const deps = { env, now: nowMs, deadline, failed: new Set(), stop: null, triesLeft: () => tries };
    // Every try of this refresh comes out of one budget, and a part that failed starts no new one.
    deps.fetchImpl = async (url, init) => {
      if (deps.stop) throw deps.stop;
      if (tries <= 0) throw own(`the read made all ${MAX_TRIES} tries it is allowed`);
      tries -= 1;
      const res = await fetchImpl(url, init);
      // Letting a body go is part of this refresh's work: it is waited for before the read settles.
      // A body is let go either way: cancelled whole, or through the reader the size cap reads it
      // with (bodycap.js cancels that reader when the body runs past CAP_BYTES).
      const track = (cancel) => (reason) => {
        const done = Promise.resolve().then(() => cancel(reason)).catch(() => {});
        letGo.add(done);
        return done;
      };
      const body = res.body;
      if (body && typeof body.cancel === "function") body.cancel = track(body.cancel.bind(body));
      if (body && typeof body.getReader === "function") {
        const getReader = body.getReader.bind(body);
        body.getReader = (...args) => {
          const reader = getReader(...args);
          if (reader && typeof reader.cancel === "function") reader.cancel = track(reader.cancel.bind(reader));
          return reader;
        };
      }
      return res;
    };
    return deps;
  };
  /** Waits for every body still being let go, never past the read's deadline. */
  const settle = async () => {
    if (!letGo.size) return;
    let timer;
    const late = new Promise((ok) => { timer = setTimeout(ok, Math.max(0, deadline - nowMs())); });
    await Promise.race([Promise.allSettled([...letGo]), late]);
    clearTimeout(timer);
  };
  const seen = { multisig: null, endSlot: 0 };
  const queueDeps = part();
  // The vault's rules, with the chain's clock as evidence the node answering is current.
  // From no earlier than this instance's floor: a node behind what was already shown is not used.
  const first = accounts([MULTISIG, CLOCK], queueDeps, after(slotFloor));
  // The programs are read at once, beside the vault, from no earlier than this instance's floor
  // (the latest slot it has read the vault or the programs at), with the chain's clock (a node more than MAX_CHAIN_LAG_MS behind is refused,
  // and the next asked): a slow vault read does not hold them up, and a cold instance with no
  // floor still shows only a current read. When the vault's first read answers from a later slot,
  // they are read again from that slot; when it fails, their own read stands. Their own slot and
  // time go with them (`programs_slot`, `programs_read_at`): the page dates a match by its own read.
  const programKeys = [...VENUE_PROGRAMS.flatMap((p) => [p.program, p.programData]), CLOCK];
  const readPrograms = async () => {
    const deps = part();
    const read = (min) => accounts(programKeys, deps, { dataSlice: { offset: 0, length: 45 }, ...after(min) });
    let r = await read(slotFloor);
    const msSlot = await first.then((x) => x.slot, () => 0);
    if (r.firstSlot < msSlot) r = await read(msSlot);
    return { ...r, at: nowMs() };
  };
  const [queueSettled, progSettled] = await Promise.allSettled([readQueue(queueDeps, seen, first), readPrograms()]);
  await settle();
  const progRead = progSettled.status === "fulfilled" ? progSettled.value : null;
  // The floor rises only from answers that passed the clock check: never to a slot no node has reached.
  slotFloor = Math.max(slotFloor, progRead?.firstSlot ?? 0, await first.then((x) => x.slot, () => 0), seen.endSlot);
  const programs = progRead ? VENUE_PROGRAMS.map((p, i) => programRow(p, progRead.value[2 * i], progRead.value[2 * i + 1])) : VENUE_PROGRAMS.map(notReadRow);
  const programsSlot = progRead ? progRead.firstSlot : null;
  const programsReadAt = progRead ? progRead.at : null;
  if (queueSettled.status === "rejected") {
    const e = queueSettled.reason;
    const err = e instanceof Error ? e : new Error(String(e));
    err.programs = programs;
    err.programsSlot = programsSlot;
    err.programsReadAt = programsReadAt;
    err.multisig = seen.multisig ?? notReadMultisig();
    throw err;
  }
  const { slot, proposalsSlots, multisig, queued, scanned } = queueSettled.value;
  return {
    state: "ok",
    read_at: nowMs(),
    slot: Math.max(slot, progRead?.slot ?? 0),
    proposals_slots: proposalsSlots,
    multisig,
    queued,
    scanned,
    programs,
    programs_slot: programsSlot,
    programs_read_at: programsReadAt,
  };
}

/**
 * A decoded multisig as the answer says it: its rules beside the registry's, the slot they were
 * read at, and whether that read is the one at the end of the refresh (`checked_at_end`), or an
 * earlier one that could not be read again.
 */
function rulesOf(ms, slot, checkedAtEnd) {
  const problems = [];
  const rec = REGISTRY_MULTISIG;
  if (ms.timeLock !== rec.timeLock) problems.push(`${ms.timeLock === 0 ? "There is no wait after approval" : `The wait is ${waitWords(ms.timeLock)}`}. Our record says ${waitWords(rec.timeLock)}.`);
  if (ms.threshold !== rec.threshold) problems.push(`It takes ${ms.threshold} of its ${ms.members.length} keys to approve. Our record says ${rec.threshold} of ${rec.members}.`);
  if (ms.members.length !== rec.members) problems.push(`It has ${ms.members.length} keys. Our record says ${rec.members}.`);
  if (ms.configAuthority !== rec.configAuthority) {
    problems.push(
      rec.configAuthority === "none"
        ? `One key can change the vault's rules alone: ${ms.configAuthority}. Our record says no key can.`
        : `The key that can change the vault's rules alone is ${ms.configAuthority === "none" ? "none" : ms.configAuthority}. Our record says ${rec.configAuthority}.`,
    );
  }
  return {
    address: MULTISIG,
    vault: VAULT,
    read: true,
    threshold: ms.threshold,
    members: ms.members.length,
    time_lock_secs: ms.timeLock,
    config_authority: ms.configAuthority,
    transaction_index: ms.transactionIndex,
    stale_transaction_index: ms.staleTransactionIndex,
    matches_registry: problems.length === 0,
    problems,
    read_slot: slot,
    checked_at_end: checkedAtEnd,
  };
}

/**
 * The vault's multisig and its queue. The multisig's rules go into `seen` as soon as they are
 * read, so a proposals read that fails after it never hides them: a cut or removed wait is
 * what the card exists to say.
 */
async function readQueue(deps, seen, first) {
  const msRead = await first;
  const msBody = bodyOf(msRead.value[0]);
  if (!msBody || msRead.value[0].owner !== SQUADS_PROGRAM) throw own("the multisig did not read as a Squads account");
  const ms = decodeMultisig(msBody);
  if (!ms) throw own("the multisig did not decode");

  seen.multisig = rulesOf(ms, msRead.slot, false);

  const to = ms.transactionIndex;
  const from = Math.max(1, to - MAX_SCAN + 1);
  const indexes = Array.from({ length: Math.max(0, to - from + 1) }, (_, k) => from + k);
  // From the multisig's slot on: an older node would answer "no proposal" for one it has not seen.
  const propRead = await accounts(indexes.map(proposalAddress), deps, after(msRead.slot));
  const open = [];
  propRead.value.forEach((v, k) => {
    if (v === null) return; // no proposal: closed, or never proposed, so nothing can carry it out
    const b = bodyOf(v);
    const p = b ? decodeProposal(b) : null;
    // An account that is there but does not read as this vault's proposal is listed as unreadable.
    if (!p || v.owner !== SQUADS_PROGRAM || p.multisig !== MULTISIG || p.transactionIndex !== indexes[k]) {
      open.push({ index: indexes[k], proposal: null, unreadable: true });
      return;
    }
    if (OPEN.has(p.status)) open.push({ index: indexes[k], proposal: p });
  });

  const floor = Math.max(msRead.slot, propRead.slot);
  const txRead = open.length ? await accounts(open.map((o) => transactionAddress(o.index)), deps, after(floor)) : { value: [], slot: 0 };
  const decodeOne = (k) => {
    const v = txRead.value[k];
    const b = bodyOf(v);
    if (!b || v.owner !== SQUADS_PROGRAM) return { type: "unreadable", actions: [], why: b ? "the transaction account is not the Squads program's" : "the transaction account does not exist" };
    return decodeTransactionAccount(b);
  };
  let decoded = open.map((_, k) => decodeOne(k));

  // The accounts an upgrade would take code from, or a close would close: does each exist now?
  const targets = [...new Set(decoded.flatMap((t) => t.actions.flatMap((a) => a.targets ?? [])))];
  const exists = new Map();
  let lastSlot = Math.max(floor, txRead.slot);
  if (targets.length) {
    const t = await accounts(targets, deps, { dataSlice: { offset: 0, length: 0 }, ...after(lastSlot) });
    targets.forEach((a, k) => exists.set(a, t.value[k] !== null));
    lastSlot = Math.max(lastSlot, t.slot);
  }

  // Money to a token account one of the named vaults owns, and no one else can close, is money to
  // that vault, by what the chain says (the independent read, 2026-12-11: a coin top-up to a reward
  // fund read as money to an unknown address). Every unnamed account an action would pay is read.
  // One not on chain yet is named only by an opening in its own transaction, for the address the
  // token-account program derives (openedForVaults). When the payees cannot be read, they stay
  // unnamed and the queue is still said: naming only ever adds a name.
  const unnamedPaid = [...new Set(decoded.flatMap((t) => t.actions.flatMap((a) => (a.paysTo ?? []).filter((x) => !x.label).map((x) => x.address))))];
  const named = new Map();
  const notThere = new Set();
  if (unnamedPaid.length) {
    const r = await namingRead(unnamedPaid, deps, lastSlot).catch(() => null);
    if (r) {
      unnamedPaid.forEach((a, k) => {
        if (notOpened(r.value[k])) notThere.add(a);
        const name = vaultTokenAccountName(r.value[k]);
        if (name) named.set(a, name);
      });
      lastSlot = Math.max(lastSlot, r.slot);
    }
  }
  decoded = decoded.map((t, k) => {
    const names = new Map(named);
    for (const [a, name] of openedForVaults(t)) if (notThere.has(a)) names.set(a, name);
    return names.size ? withNames(names, () => decodeOne(k)) : t;
  });

  // The rules the queue is judged by (its wait, which proposals are stale, how far the scan
  // went) must be the ones every read above saw. The multisig is read again from the last of
  // those reads' slots on: the same bytes, and the queue is said; changed, and it is not, and the
  // newer rules are (through `seen`). Its indexes only move forward, so the same bytes mean no
  // transaction was added and none made stale in between. They do not mean no proposal was
  // opened: one can be opened later for a transaction already there, without touching the
  // multisig. So the list is said as the proposals stood at their own reads (`proposals_slots`):
  // past 100 they are read in batches, each answered at its own slot, so that is a range, from
  // the earliest batch's slot to the latest's, and the page says it as one.
  // With the chain's clock, as the first read: its slot then raises this instance's floor, whatever
  // it finds, so a node from before rules it saw is never used again (CodeRabbit, 2026-12-11).
  const again = await accounts([MULTISIG, CLOCK], deps, after(lastSlot));
  seen.endSlot = again.slot;
  const now = again.value[0];
  if (!now || now.owner !== msRead.value[0].owner || now.data[0] !== msRead.value[0].data[0]) {
    const b = now && now.owner === SQUADS_PROGRAM ? bodyOf(now) : null;
    const newer = b ? decodeMultisig(b) : null;
    // Newer rules replace the first ones only when they decode. Bytes that do not are a node's
    // junk, not a change: the rules as first read stay (`seen`), said as not checked again, so a
    // cut wait already read is never dropped by one bad answer.
    if (!newer) throw own("the vault's rules could not be read again at the end of the check");
    seen.multisig = rulesOf(newer, again.slot, true);
    throw own("the vault changed while its queue was read");
  }
  const multisig = rulesOf(ms, again.slot, true);
  seen.multisig = multisig;

  const queued = open.map((o, k) => {
    const t = decoded[k];
    const p = o.proposal;
    // Squads' old "Executing" state is said as "running"; the page never names the step that carries one out.
    const status = p?.status === "executing" ? "running" : (p?.status ?? "unreadable");
    const stale = o.index <= ms.staleTransactionIndex;
    let canStillRun = true;
    let whyNot = null;
    if (!p) {
      canStillRun = true; // unknown: never counted as harmless
    } else if ((status === "draft" || status === "active") && stale) {
      canStillRun = false;
      whyNot = "A later change to the vault's own rules made it stale: it can no longer be approved.";
    } else if (status === "approved" && stale && t.type === "config") {
      canStillRun = false;
      whyNot = "A later change to the vault's own rules made it stale: a stale rule change can no longer run.";
    }
    // An account it would close or upgrade from that does not exist now: as the chain stands it
    // would fail. It stays queued, because an account created again at that address would let it
    // run (an upgrade's new buffer could hold any code), and the page says what it waits on.
    const blockedBy = [...new Set(t.actions.flatMap((a) => (a.targets ?? []).filter((x) => exists.get(x) === false)))];
    return {
      index: o.index,
      proposal: proposalAddress(o.index),
      transaction: transactionAddress(o.index),
      status,
      status_at: p?.timestamp ?? null,
      approvals: p?.approved.length ?? null,
      rejections: p?.rejected.length ?? null,
      cancel_votes: p?.cancelled.length ?? null,
      runnable_at: status === "approved" && p.timestamp !== null ? p.timestamp + ms.timeLock : null,
      can_still_run: canStillRun,
      why_not: whyNot,
      blocked_by: blockedBy,
      type: t.type,
      why_unreadable: t.why ?? null,
      actions: t.actions.map((a) => {
        const missing = (a.targets ?? []).filter((x) => exists.get(x) === false);
        const { targets: _t, ...rest } = a;
        return missing.length ? { ...rest, missing } : rest;
      }),
    };
  });

  return {
    slot: Math.max(lastSlot, again.slot),
    // No proposal to read: the multisig's own read said so, at its slot.
    proposalsSlots: indexes.length ? { from: propRead.firstSlot, to: propRead.slot } : { from: msRead.slot, to: msRead.slot },
    multisig,
    queued,
    scanned: { from: indexes[0] ?? null, to: indexes.at(-1) ?? null },
  };
}

/**
 * Every part was read, all of it: only such an answer is kept, here or at the edge. A proposal or
 * transaction account that did not read as one is shown as unreadable, and read again soon: a node's
 * bad answer is never kept for minutes (CodeRabbit, 2026-12-11).
 */
const isWhole = (answer) =>
  answer.programs.every((p) => p.read && p.complete) && answer.queued.every((p) => p.status !== "unreadable" && p.type !== "unreadable");

/** A failed read that still saw the vault's rules or a program differ from our record. */
const sawDiffer = (err) => (err.multisig?.read === true && !err.multisig.matches_registry) || (err.programs ?? []).some((p) => p.read && !p.matches_registry);
/**
 * A failed read that saw a proposal added since the kept answer: that answer no longer says the
 * queue (the fifth independent read, 2026-12-11).
 */
const queueMoved = (err, kept) => err.multisig?.read === true && err.multisig.transaction_index !== kept.multisig.transaction_index;

/**
 * One refresh: a token from the budget every instance shares, then the read. Whatever it gives is
 * kept: a whole answer for CACHE_MS, a half one or a failure (its error, and when) for RETRY_AFTER_MS.
 *
 * When the budget refuses, the last whole answer is given, dated as read, but never over something
 * newer this instance saw: a later answer that was not whole, or a failed read that saw the rules or
 * a program differ, or the queue move on (queueMoved), puts it out of use. Nothing older replaces a
 * newer difference (the fourth and fifth independent reads and CodeRabbit, 2026-12-11). It is kept
 * no longer than KEEP_LAST_MS from its read.
 */
async function refresh({ fetchImpl, env, nowMs, mayRefresh, answerBy }) {
  try {
    if (!(await mayRefresh())) {
      const left = lastWhole ? lastWhole.read_at + KEEP_LAST_MS - nowMs() : 0;
      if (left > 0) {
        cache = { at: nowMs(), ms: Math.min(RETRY_AFTER_MS, left), answer: lastWhole };
        return lastWhole;
      }
      throw own(`the reader's ${REFRESHES_PER_MIN} chain reads a minute are used, or could not be counted just now`);
    }
    const answer = await readOnce({ fetchImpl, env, nowMs, answerBy });
    const whole = isWhole(answer);
    cache = { at: nowMs(), ms: whole ? CACHE_MS : RETRY_AFTER_MS, answer };
    lastWhole = whole ? answer : null;
    return answer;
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    err.readAt ??= nowMs();
    if (sawDiffer(err) || (lastWhole && queueMoved(err, lastWhole))) lastWhole = null;
    cache = { at: nowMs(), ms: RETRY_AFTER_MS, error: err };
    throw err;
  }
}

/** This instance's kept answer or failure, while it is kept; else null. */
function kept(nowMs) {
  return cache && nowMs() - cache.at < cache.ms ? cache : null;
}

/**
 * The answer, from this instance's cache while it is kept. One read at a time per instance: a
 * request that finds an answer, or joins a read already running, costs the chain nothing.
 */
export async function readVaultQueue({
  fetchImpl = globalThis.fetch,
  env = process.env,
  nowMs = () => Date.now(),
  mayRefresh = () => takeGlobalToken(REFRESH_BUDGET),
  answerBy = Infinity,
} = {}) {
  const hit = kept(nowMs);
  if (hit) {
    if (hit.error) throw hit.error;
    return hit.answer;
  }
  if (!inflight) {
    inflight = refresh({ fetchImpl, env, nowMs, mayRefresh, answerBy }).finally(() => {
      inflight = null;
    });
  }
  return inflight;
}

/**
 * The breaker, charged once for the read about to start. A request that comes while that charge is
 * asked waits on it and shares its answer; one that comes while the read runs joins the read, not
 * charged. The charge is asked with a reply that only records, and a refusal is written to each
 * request's own reply. Admitted, the read is started (`startRead`) before the charge is let go, in
 * the same step: no request can find neither a charge being asked nor a read running in between,
 * and charge the breaker again for the same read (CodeRabbit, 2026-12-11).
 */
async function breakerAdmits(res, startRead) {
  if (inflight) return true;
  admission ??= (async () => {
    const said = recordingReply();
    const ok = await checkGlobalLimit(said, ROUTE_BREAKER);
    if (ok) startRead().catch(() => { /* each request awaits the same read, and answers its failure */ });
    return { ok, said };
  })().finally(() => {
    admission = null;
  });
  const { ok, said } = await admission;
  if (!ok) said.writeTo(res);
  return ok;
}

/** A reply that keeps what is written to it, to write it again to each request that shares it. */
function recordingReply() {
  const headers = [];
  let code = 0;
  let body;
  const r = {
    setHeader: (k, v) => {
      headers.push([k, v]);
      return r;
    },
    status: (c) => {
      code = c;
      return r;
    },
    json: (b) => {
      body = b;
      return r;
    },
    writeTo: (res) => {
      for (const [k, v] of headers) res.setHeader(k, v);
      if (code) res.status(code).json(body);
    },
  };
  return r;
}

function setCors(req, res) {
  const origin = req.headers?.origin || "";
  if (origin && isOriginAllowed(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

export async function handleVaultQueue(req, res, { fetchImpl = globalThis.fetch, env = process.env, nowMs = () => Date.now(), mayRefresh } = {}) {
  setCors(req, res);
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  if (!isRequestOriginAllowed(req)) return res.status(403).json({ error: "Origin not allowed" });
  // One deadline from here: the two limits (each may take its client's whole timeout), the budget
  // and the chain read all fit inside it, and the page hears this reply, "not read" included,
  // before it gives up on its own (VAULT_QUEUE_TIMEOUT_MS; CodeRabbit, 2026-12-11).
  const answerBy = nowMs() + ANSWER_WITHIN_MS;
  // A kept answer costs the chain nothing, so it is given before any limit is charged, as
  // venueTvl.js does: requests that cost nothing upstream never spend the breaker. A request
  // that would start a read is charged per address, then looks again (a read may have ended
  // meanwhile), and the breaker is charged once for the read that starts (breakerAdmits).
  const read = () => readVaultQueue({ fetchImpl, env, nowMs, answerBy, ...(mayRefresh ? { mayRefresh } : {}) });
  if (!kept(nowMs)) {
    if (!(await checkRateLimit(req, res, ROUTE_LIMIT))) return;
    if (!kept(nowMs) && !(await breakerAdmits(res, read))) return;
  }
  try {
    const answer = await read();
    // An answer older than its cache time (the last whole one, given when the budget refused) is
    // this instance's to give, dated as read: the edge never keeps it as if just read.
    const edge = isWhole(answer) && nowMs() - answer.read_at < CACHE_MS;
    res.setHeader("Cache-Control", edge ? `s-maxage=${EDGE_MAX_AGE_SEC}, stale-while-revalidate=${SWR_SECS}` : "private, no-store");
    return res.status(200).json(answer);
  } catch (e) {
    // The queue was not read. The vault's rules and the program rows go with the answer, each as
    // read or "not read", and when they were read: the page says a match as of then, never as now.
    // A failure kept for RETRY_AFTER_MS keeps its own time.
    res.setHeader("Cache-Control", "private, no-store");
    return res.status(502).json({
      state: "unread",
      read_at: e?.readAt ?? nowMs(),
      detail: e instanceof ReadError ? logSafe(e.message) : "the chain could not be read just now",
      multisig: e?.multisig ?? notReadMultisig(),
      programs: e?.programs ?? VENUE_PROGRAMS.map(notReadRow),
      programs_slot: e?.programsSlot ?? null,
      programs_read_at: e?.programsReadAt ?? null,
    });
  }
}
