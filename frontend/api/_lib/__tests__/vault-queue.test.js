// /api/vault-queue: what the team's vault has queued, and the four Solana programs it holds, read
// from chain. The rules under test are the ones an LP relies on when they treat the 48-hour wait
// as their exit window:
//   - every proposal that can still be approved or carried out is listed, and nothing finished is;
//   - each one says what it does, decoded from the real bytes: the real proposals #18 and #32 to
//     #39 are the test data (mainnet, read 2026-12-07), and each is held to what the vault's own
//     records say it was, not to what this decoder happens to print;
//   - an instruction it cannot name is shown raw, never hidden or summarised as harmless;
//   - the countdown is the approval time plus the multisig's time lock, as Squads enforces it;
//   - a program row agrees with the registry or says what differs, and an unread row is unread;
//   - the answer is cached, so a visitor costs the chain nothing;
//   - the words say "queued", never "will happen", and never offer to carry anything out.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { base58 } from "@scure/base";
import REGISTRY from "../../../scripts/addresses.json";
import { FX, CLOCK, clockAccount, chain as serveChain } from "../../__tests__/__fixtures__/vault-queue/chain.js";

vi.mock("../ratelimit.js", () => ({
  checkRateLimit: vi.fn(async () => true),
  checkGlobalLimit: vi.fn(async () => true),
  takeGlobalToken: vi.fn(async () => true),
}));
const { takeGlobalToken, checkRateLimit, checkGlobalLimit } = await import("../ratelimit.js");

const {
  handleVaultQueue,
  readVaultQueue,
  decodeMultisig,
  decodeProposal,
  decodeTransactionAccount,
  describeInstruction,
  describeConfigAction,
  decodeConfigActions,
  __resetVaultQueue,
  SQUADS_PROGRAM,
  MULTISIG,
  VAULT,
  VENUE_PROGRAMS,
  REGISTRY_MULTISIG,
  KNOWN_ACCOUNTS,
  VAULT_FUNDS,
  KEEP_LAST_MS,
  MAX_CHAIN_LAG_MS,
  CACHE_MS,
  READ_DEADLINE_MS,
  MAX_TRIES,
  RETRY_AFTER_MS,
  REFRESHES_PER_MIN,
  proposalAddress,
} = await import("../vault-queue.js");

const b64 = (s) => Uint8Array.from(Buffer.from(s, "base64"));
const row = (id) => REGISTRY.solana.find((e) => e.id === id);
const ENV = { SOLANA_RPC_URL: "https://rpc.test" };

const LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";
const ROBOT = "9WAugU3g3YECwuEuoPy3NEH5Co475fHATGdjr2dy2Fcz";
const PUBLIC_TIER = "CapqvAA9HvERTwzmE26xrtFhMaNcaXXoQUADpBWqWjKy";
const LAUNCH_TIER = "BHMteE8u6LAppswQmFmd2h7hp1fCfWtGahvVJnhRk8jW";
const VAULT_WSOL = "2sa31zceMSTAAbSu5wfSnNA6sBYzS7r97nvZYaQouEXa";
const DEPLOYER = "CqcVvaMvesrSKrUSbqBqr9mLjKLJuYqhaXg1gXpR41cg";

/** Squads' create-time TransactionMessage (one-byte counts, two-byte data lengths), as the vault proposed it. */
function compactMessage(data) {
  const b = Buffer.from(data, "base64");
  let o = 8 + 2; // discriminator, vault_index, ephemeral_signers
  const len = b.readUInt32LE(o);
  o += 4;
  const m = b.subarray(o, o + len);
  let p = 3;
  const keys = [];
  for (let n = m[p++], i = 0; i < n; i++, p += 32) keys.push(base58.encode(Uint8Array.from(m.subarray(p, p + 32))));
  const ixs = [];
  for (let n = m[p++], i = 0; i < n; i++) {
    const program = keys[m[p++]];
    const accounts = [];
    for (let k = m[p++], j = 0; j < k; j++) accounts.push(keys[m[p++]]);
    const dl = m.readUInt16LE(p);
    p += 2;
    ixs.push({ programId: program, accounts, data: Uint8Array.from(m.subarray(p, p + dl)) });
    p += dl;
  }
  expect(m[p], "no address table lookups in a proposal of ours").toBe(0);
  return ixs;
}
const createdActions = (i) => compactMessage(FX.creates[i].data).map(describeInstruction);

/** A JSON-RPC stand-in serving the captured accounts (shared with the page's tests). */
const chain = (opts = {}) => serveChain({ ...opts, fn: (impl) => vi.fn(impl) });

const NOW = Date.parse("2026-12-07T21:00:00Z");

beforeEach(() => __resetVaultQueue());

describe("the multisig, as Squads stores it", () => {
  it("decodes the live vault's settings, and they are the registry's", () => {
    const m = decodeMultisig(b64(FX.multisig.data));
    expect(m).toMatchObject({ threshold: 2, timeLock: 172_800, transactionIndex: 39, staleTransactionIndex: 14, configAuthority: "none" });
    expect(m.members).toHaveLength(2);
    const want = row("squads-multisig").expect;
    expect(REGISTRY_MULTISIG).toEqual({ threshold: want.threshold, members: want.members, timeLock: want.timeLock, configAuthority: want.configAuthority });
  });

  it("refuses a body that is not a Multisig (a proposal's bytes, for one)", () => {
    expect(decodeMultisig(b64(FX.proposals[18].data))).toBeNull();
  });
});

describe("a proposal, as Squads stores it", () => {
  it.each([
    [18, "approved", "2026-10-21T06:54:02.000Z"],
    [37, "approved", "2026-11-29T04:42:08.000Z"],
    [38, "executed", "2026-12-03T03:47:13.000Z"],
    [39, "approved", "2026-12-03T03:53:06.000Z"],
  ])("#%i is %s at %s, with both keys' approvals", (i, status, at) => {
    const p = decodeProposal(b64(FX.proposals[i].data));
    expect(p.transactionIndex).toBe(i);
    expect(p.multisig).toBe(MULTISIG);
    expect(p.status).toBe(status);
    expect(new Date(p.timestamp * 1000).toISOString()).toBe(at);
    expect(p.approved).toHaveLength(2);
  });
});

describe("what each real proposal does, decoded", () => {
  const all = (actions) => actions.map((a) => a.say).join(" | ");

  it("#18 closes the old roll-back buffer and sends its SOL to the deployer key (vault records: ONE loader Close)", () => {
    const t = decodeTransactionAccount(b64(FX.transactions[18].data));
    expect(t.type).toBe("vault");
    expect(t.actions).toHaveLength(1);
    const [a] = t.actions;
    expect(a).toMatchObject({ programId: LOADER, name: "close", kind: "money", decoded: true });
    expect(a.accounts.map((x) => x.address)).toEqual(["7ZSMwH3NXcJE2Am2Xui2TnziDUz56orwqBKcHeVevHuD", DEPLOYER, VAULT]);
    expect(a.say).toContain("7ZSMwH3NXcJE2Am2Xui2TnziDUz56orwqBKcHeVevHuD");
    expect(a.say).toContain(DEPLOYER);
    expect(a.targets).toEqual(["7ZSMwH3NXcJE2Am2Xui2TnziDUz56orwqBKcHeVevHuD"]);
  });

  it("#32 upgrades the swap pool program (vault records: the swap-guard build)", () => {
    const [a, ...rest] = createdActions(32);
    expect(rest).toEqual([]);
    expect(a).toMatchObject({ programId: LOADER, name: "upgrade", kind: "upgrade", decoded: true });
    expect(a.accounts[1].address).toBe("EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT");
    expect(a.accounts[0].address).toBe("F475omgJMd5mnDXJFyjHTkg9zs7WSb6ek9dFoUmUvi5V");
    expect(a.say).toMatch(/swap pool program/i);
  });

  it("#33 switches the swap guard on, on both fee tiers", () => {
    const acts = createdActions(33);
    expect(acts.map((a) => [a.name, a.accounts[1].address])).toEqual([
      ["update_amm_config", PUBLIC_TIER],
      ["update_amm_config", LAUNCH_TIER],
    ]);
    for (const a of acts) {
      expect(a.kind).toBe("switches");
      expect(a.say).toMatch(/swap guard on/i);
    }
  });

  it("#34 names the price robot keeper of both fee tiers", () => {
    const acts = createdActions(34);
    expect(acts.map((a) => a.accounts[1].address).sort()).toEqual([LAUNCH_TIER, PUBLIC_TIER].sort());
    for (const a of acts) {
      expect(a).toMatchObject({ name: "update_amm_config", kind: "keys" });
      expect(a.say).toContain(ROBOT);
      expect(a.say).toMatch(/keeper/i);
    }
  });

  it("#35 upgrades the swap pool program from buffer DK9gsX48… (vault records: THE UPGRADE, loader instruction 3)", () => {
    const [a, ...rest] = createdActions(35);
    expect(rest).toEqual([]);
    expect(a).toMatchObject({ name: "upgrade", kind: "upgrade" });
    expect(a.accounts[2].address).toBe("DK9gsX48L5qknhRDLCbQewPRShrheEFuZe61312UMLDb");
    expect(a.say).toContain("DK9gsX48L5qknhRDLCbQewPRShrheEFuZe61312UMLDb");
    expect(a.targets).toEqual(["DK9gsX48L5qknhRDLCbQewPRShrheEFuZe61312UMLDb"]);
  });

  it("#36 and #37 are config changes: the rent collector, set to the vault", () => {
    for (const i of [36, 37]) {
      const b = Buffer.from(FX.creates[i].data, "base64");
      const { actions } = decodeConfigActions(Uint8Array.from(b), 8);
      expect(actions).toHaveLength(1);
      expect(actions[0]).toMatchObject({ name: "set_rent_collector", kind: "other", decoded: true });
      expect(actions[0].say).toContain(VAULT);
    }
    const t = decodeTransactionAccount(b64(FX.transactions[37].data));
    expect(t.type).toBe("config");
    expect(t.actions.map((a) => a.name)).toEqual(["set_rent_collector"]);
  });

  it("#38 closes the vault's wrapped-SOL fee account into the vault", () => {
    const t = decodeTransactionAccount(b64(FX.transactions[38].data));
    expect(t.actions.map((a) => [a.name, a.kind])).toEqual([["close_account", "money"]]);
    expect(t.actions[0].accounts.map((x) => x.address)).toEqual([VAULT_WSOL, VAULT, VAULT]);
    // The create transaction proposed the same bytes the account holds.
    expect(createdActions(38).map((a) => a.say)).toEqual(t.actions.map((a) => a.say));
  });

  it("#39 moves 0.1 SOL of the vault into its wrapped-SOL account (vault records: the owner's 0.1 SOL wrap)", () => {
    const t = decodeTransactionAccount(b64(FX.transactions[39].data));
    expect(t.actions.every((a) => a.decoded)).toBe(true);
    const send = t.actions.find((a) => a.name === "transfer");
    expect(send).toMatchObject({ kind: "money" });
    expect(send.say).toContain("0.1 SOL");
    expect(send.accounts.map((x) => x.address)).toEqual([VAULT, VAULT_WSOL]);
    expect(t.actions.map((a) => a.name)).toContain("sync_native");
    // Every coin is said with its ticker beside its whole address.
    const open = t.actions.find((a) => a.name === "create_token_account_if_missing" || a.name === "create_token_account");
    expect(open.say).toContain("for token So11111111111111111111111111111111111111112 (wrapped SOL)");
    expect(all(createdActions(39))).toBe(all(t.actions));
  });

  it("names the registry's accounts, and every address is said whole", () => {
    const [a] = decodeTransactionAccount(b64(FX.transactions[18].data)).actions;
    expect(a.accounts[1]).toMatchObject({ address: DEPLOYER, label: expect.any(String) });
    for (const x of a.accounts) expect(x.address).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  });
});

describe("what it cannot name, it shows raw", () => {
  it("an unknown program's instruction keeps its program, accounts and bytes", () => {
    const a = describeInstruction({ programId: "Stake11111111111111111111111111111111111111", accounts: [VAULT], data: Uint8Array.of(9, 0, 0, 0, 7) });
    expect(a).toMatchObject({ decoded: false, kind: "unknown", programId: "Stake11111111111111111111111111111111111111", dataHex: "0900000007" });
    expect(a.say).toMatch(/not decoded/i);
  });

  it("a known program with an unknown instruction is raw too, not guessed", () => {
    const a = describeInstruction({ programId: "EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT", accounts: [VAULT], data: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8) });
    expect(a).toMatchObject({ decoded: false, kind: "unknown" });
    expect(a.program).toMatch(/swap pool program/i);
  });

  it("an update_amm_config setting it does not know is raw, not a guess", () => {
    const [guardOn] = compactMessage(FX.creates[33].data);
    const data = Uint8Array.from(guardOn.data);
    data[8] = 42; // param
    expect(describeInstruction({ ...guardOn, data })).toMatchObject({ decoded: false, kind: "unknown" });
  });

  it("a transaction account cut short is unreadable, never an empty list", () => {
    const whole = b64(FX.transactions[39].data);
    const t = decodeTransactionAccount(whole.subarray(0, whole.length - 20));
    expect(t.type).toBe("unreadable");
    expect(t.actions).toEqual([]);
  });

  it("a transaction account with bytes left over is unreadable: the layout read did not account for all of it", () => {
    const whole = b64(FX.transactions[39].data);
    const longer = new Uint8Array(whole.length + 4);
    longer.set(whole);
    expect(decodeTransactionAccount(longer)).toMatchObject({ type: "unreadable", actions: [] });
  });

  it("a config action it does not know stops the decode and says so", () => {
    const b = Buffer.from(FX.creates[37].data, "base64");
    b[12] = 99; // the action's tag
    const { actions, unreadable } = decodeConfigActions(Uint8Array.from(b), 8);
    expect(unreadable).toBe(true);
    expect(actions.at(-1)).toMatchObject({ decoded: false, kind: "unknown" });
  });
});

describe("readVaultQueue: the live read", () => {
  it("lists exactly the proposals that can still be approved or carried out, each with its countdown", async () => {
    const { fetchImpl } = chain();
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.state).toBe("ok");
    expect(q.slot).toBe(FX.slot);
    expect(q.queued.map((p) => p.index)).toEqual([18, 37, 39]);
    for (const p of q.queued) {
      expect(p.status).toBe("approved");
      expect(p.runnable_at).toBe(p.status_at + 172_800);
      expect(p.can_still_run).toBe(true);
      expect(p.approvals).toBe(2);
    }
    expect(q.queued.find((p) => p.index === 39).runnable_at).toBe(Date.parse("2026-12-05T03:53:06Z") / 1000);
    expect(q.scanned).toEqual({ from: 1, to: 39 });
  });

  it("says when what a proposal would close or upgrade from no longer exists", async () => {
    const { fetchImpl } = chain();
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    const p18 = q.queued.find((p) => p.index === 18);
    expect(p18.actions[0].missing).toEqual(["7ZSMwH3NXcJE2Am2Xui2TnziDUz56orwqBKcHeVevHuD"]);
  });

  it("an Active proposal counts its votes and has no countdown yet; a stale one can no longer be approved", async () => {
    const activate = (i) => {
      const b = Buffer.from(FX.proposals[i].data, "base64");
      b[48] = 1; // Active
      return { ...FX.proposals[i], data: b.toString("base64") };
    };
    // A later rules change made everything up to #38 stale.
    const ms = Buffer.from(FX.multisig.data, "base64");
    ms.writeBigUInt64LE(38n, 86);
    const { fetchImpl } = chain({
      override: {
        [FX.proposals[39].address]: activate(39),
        [FX.proposals[37].address]: activate(37),
        [FX.multisig.address]: { ...FX.multisig, data: ms.toString("base64") },
      },
    });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    const byIndex = Object.fromEntries(q.queued.map((p) => [p.index, p]));
    expect(byIndex[39]).toMatchObject({ status: "active", runnable_at: null, can_still_run: true, approvals: 2 });
    // Active and stale: Squads refuses its approval.
    expect(byIndex[37]).toMatchObject({ status: "active", can_still_run: false });
    expect(byIndex[37].why_not).toMatch(/stale|no longer be approved/i);
    // Approved before it went stale, and a vault transaction: Squads still lets it run.
    expect(byIndex[18]).toMatchObject({ status: "approved", can_still_run: true });
  });

  it("an approved config change that went stale can no longer run", async () => {
    const ms = Buffer.from(FX.multisig.data, "base64");
    ms.writeBigUInt64LE(38n, 86);
    const { fetchImpl } = chain({ override: { [FX.multisig.address]: { ...FX.multisig, data: ms.toString("base64") } } });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.queued.find((p) => p.index === 37)).toMatchObject({ type: "config", can_still_run: false });
  });

  it("every program row agrees with the registry today, and says so", async () => {
    const { fetchImpl } = chain();
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.programs.map((p) => p.id)).toEqual(VENUE_PROGRAMS.map((p) => p.id));
    for (const p of q.programs) {
      expect(p).toMatchObject({ read: true, is_program: true, upgrade_authority: VAULT, matches_registry: true, problems: [] });
      expect(Number.isSafeInteger(p.last_deploy_slot)).toBe(true);
    }
    expect(q.multisig).toMatchObject({ read: true, threshold: 2, members: 2, time_lock_secs: 172_800, matches_registry: true });
  });

  it("a program whose upgrade key moved is not green, and says both values", async () => {
    const cp = FX.programs["EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT"].programData;
    const b = Buffer.from(cp.data, "base64");
    b.set(base58.decode(DEPLOYER), 13);
    const { fetchImpl } = chain({ override: { [cp.address]: { ...cp, data: b.toString("base64") } } });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    const row0 = q.programs[0];
    expect(row0.matches_registry).toBe(false);
    expect(row0.upgrade_authority).toBe(DEPLOYER);
    expect(row0.problems.join(" ")).toContain(DEPLOYER);
    expect(row0.problems.join(" ")).toContain(VAULT);
  });

  it("a program that was made permanent (no upgrade key) is not green either", async () => {
    const cp = FX.programs["7ghzbbmq59QEbdweSzM1ggpeBH1Q2CyxZg4Tr2x8Aso"].programData;
    const b = Buffer.from(cp.data, "base64");
    b[12] = 0;
    const { fetchImpl } = chain({ override: { [cp.address]: { ...cp, data: b.toString("base64") } } });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.programs[1]).toMatchObject({ upgrade_authority: null, matches_registry: false });
  });

  it("a program account that is gone reads as gone, not as a match", async () => {
    const { fetchImpl } = chain({ override: { "EJLP5GEJXEyPTdoKbGtp2xJiREJpE4DkHSWbVEs9FfUQ": null } });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.programs[2]).toMatchObject({ read: true, matches_registry: false, upgrade_authority: null, upgrade_authority_read: false });
    expect(q.programs[2].problems.join(" ")).toMatch(/does not exist/i);
  });

  it("reads cheaply: a handful of calls, sliced program reads, no program scan", async () => {
    const { fetchImpl, calls } = chain();
    await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(calls.length).toBeLessThanOrEqual(6); // the five reads, and the multisig read again after the scan
    expect(calls.every((c) => c.method === "getMultipleAccounts")).toBe(true);
    const programs = calls.find((c) => c.keys.includes(VENUE_PROGRAMS[0].program));
    expect(programs.n).toBe(9); // the four programs, their four code accounts, and the chain's clock
    expect(programs.keys.at(-1)).toBe(CLOCK);
    expect(programs.slice).toEqual({ offset: 0, length: 45 });
    expect(calls[0].keys).toEqual([MULTISIG, CLOCK]); // the vault's rules, with the clock
  });

  it("keeps a good answer for a few minutes, so a second visitor costs nothing", async () => {
    const { fetchImpl } = chain();
    let now = NOW;
    await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => now });
    const n = fetchImpl.mock.calls.length;
    now += CACHE_MS - 1;
    await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => now });
    expect(fetchImpl.mock.calls.length).toBe(n);
    now += 2;
    await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => now });
    expect(fetchImpl.mock.calls.length).toBeGreaterThan(n);
  });
});

describe("the words", () => {
  it("say queued, never will happen, and never offer to carry anything out", async () => {
    const { fetchImpl } = chain();
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    const decoded = [32, 33, 34, 35, 38, 39].flatMap(createdActions);
    const text = JSON.stringify([q, decoded.map((a) => a.say)]);
    expect(text).not.toMatch(/\bwill\b/i);
    expect(text).not.toMatch(/execut/i);
    expect(text).not.toMatch(/—/); // no em dash in venue copy
  });

  it("config actions say what they change in the vault's own rules", () => {
    expect(describeConfigAction({ tag: 2, newThreshold: 1 }).say).toMatch(/1 of/);
    expect(describeConfigAction({ tag: 3, newTimeLock: 0 }).say).toBe("Remove the wait after approval: a change could then run as soon as it is approved.");
    expect(describeConfigAction({ tag: 3, newTimeLock: 3_600 }).say).toBe("Change the wait after approval to 1 hour.");
    expect(describeConfigAction({ tag: 3, newTimeLock: 172_800 }).say).toBe("Change the wait after approval to 48 hours.");
    expect(describeConfigAction({ tag: 3, newTimeLock: 0 }).kind).toBe("keys");
  });
});

describe("handleVaultQueue", () => {
  const res = () => {
    const r = { headers: {}, statusCode: 0, body: null };
    r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
    r.status = (s) => { r.statusCode = s; return r; };
    r.json = (b) => { r.body = b; return r; };
    r.end = () => r;
    return r;
  };
  const req = (method = "GET") => ({ method, headers: {}, query: {} });

  it("answers GET, cached at the edge for a few minutes", async () => {
    const { fetchImpl } = chain();
    const r = res();
    await handleVaultQueue(req(), r, { fetchImpl, env: ENV, nowMs: () => NOW });
    expect(r.statusCode).toBe(200);
    expect(r.headers["cache-control"]).toMatch(/s-maxage=\d+/);
    expect(r.body.queued.map((p) => p.index)).toEqual([18, 37, 39]);
  });

  it("an unreadable chain is a 502 the edge does not keep", async () => {
    const { fetchImpl } = chain({ fail: true });
    const r = res();
    await handleVaultQueue(req(), r, { fetchImpl, env: ENV, nowMs: () => NOW });
    expect(r.statusCode).toBe(502);
    expect(r.headers["cache-control"]).toBe("private, no-store");
    expect(r.body.state).toBe("unread");
  });

  it("a 502 says when it was read, as a good answer does: the page dates every row it carries", async () => {
    const { fetchImpl } = chain({ fail: true });
    const r = res();
    await handleVaultQueue(req(), r, { fetchImpl, env: ENV, nowMs: () => NOW + 4_000 });
    expect(r.statusCode).toBe(502);
    expect(r.body.read_at).toBe(NOW + 4_000);
  });

  it("refuses anything but GET", async () => {
    const r = res();
    await handleVaultQueue(req("POST"), r, { fetchImpl: vi.fn(), env: ENV });
    expect(r.statusCode).toBe(405);
  });
});

describe("pinned to the registry (scripts/addresses.json)", () => {
  it("the Squads program, multisig and vault", () => {
    expect(SQUADS_PROGRAM).toBe("SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf");
    expect(MULTISIG).toBe(row("squads-multisig").address);
    expect(VAULT).toBe(row("squads-vault").address);
  });

  it("each venue program, its program data account and its registered upgrade key", () => {
    expect(VENUE_PROGRAMS.map((p) => p.id)).toEqual(["cp-swap-program-restart", "range-clmm-program", "bayla-ladder-program", "tegridy-launch-program-restart"]);
    const dataIds = { "cp-swap-program-restart": "cp-swap-programdata-restart", "range-clmm-program": "range-clmm-programdata", "bayla-ladder-program": "bayla-ladder-programdata", "tegridy-launch-program-restart": "tegridy-launch-programdata-restart" };
    for (const p of VENUE_PROGRAMS) {
      expect(p.program).toBe(row(p.id).address);
      expect(row(p.id).expect.type).toBe("executable");
      expect(p.programData).toBe(row(dataIds[p.id]).address);
      const holder = REGISTRY.solanaFields.accounts[dataIds[p.id]].upgradeAuthority;
      expect(p.upgradeAuthority).toBe(row(holder).address);
    }
  });

  it("every named account is a registry row at its whole address, or one of the multisig's own vaults (vault-queue.funds.test.js derives those)", () => {
    for (const [address, { id }] of Object.entries(KNOWN_ACCOUNTS)) {
      if (!(id in VAULT_FUNDS)) expect(row(id)?.address, id).toBe(address);
    }
    expect(Object.values(KNOWN_ACCOUNTS).filter(({ id }) => id in VAULT_FUNDS)).toHaveLength(2);
  });
});

// ── CodeRabbit's review of 912ad3269 (2026-12-08): each rule below failed on that commit ──────

/** A distinct stand-in address per number, none of them a registry row. */
const K = (n) => base58.encode(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? n : 7)));
const ixDisc = (name) => [...createHash("sha256").update(`global:${name}`).digest().subarray(0, 8)];
const u64 = (n) => [...Buffer.from(new BigUint64Array([BigInt(n)]).buffer)];
const CP_SWAP = VENUE_PROGRAMS[0].program;
const CLMM = VENUE_PROGRAMS[1].program;
const LADDER = VENUE_PROGRAMS[2].program;

describe("each instruction names the account at its own place (the programs' account lists)", () => {
  const [SIGNER, NAMED, OTHER, MORE] = [K(1), K(2), K(3), K(4)];
  // [instruction, what it names, program, accounts in the program's order, argument bytes]
  const cases = [
    // cp-swap create/close_permission_pda.rs: owner, permission_authority, permission PDA, system.
    ["create_permission_pda", "the authority it lets open launch pools", CP_SWAP, [SIGNER, NAMED, OTHER, MORE], []],
    ["close_permission_pda", "the authority it stops letting open launch pools", CP_SWAP, [SIGNER, NAMED, OTHER, MORE], []],
    // cp-swap and range create/close_support_mint_associated.rs: owner, token_mint, the support record, system.
    ["create_support_mint_associated", "the coin", CP_SWAP, [SIGNER, NAMED, OTHER, MORE], []],
    ["close_support_mint_associated", "the coin", CP_SWAP, [SIGNER, NAMED, OTHER, MORE], []],
    ["create_support_mint_associated", "the coin", CLMM, [SIGNER, NAMED, OTHER, MORE], []],
    ["close_support_mint_associated", "the coin", CLMM, [SIGNER, NAMED, OTHER, MORE], []],
    // range collect_remaining_rewards.rs: reward_funder, funder_token_account, pool_state, reward_token_vault, ...
    // (the funder's token account is named too, as where the rewards go back to)
    ["collect_remaining_rewards", "the pool", CLMM, [SIGNER, MORE, NAMED, OTHER], [0]],
    // range set_reward_params.rs: authority, amm_config, pool_state, operation_state, ...
    ["set_reward_params", "the pool", CLMM, [SIGNER, OTHER, NAMED, MORE], [0, ...u64(1), ...u64(0), ...u64(1_765_000_000), ...u64(1_766_000_000)]],
    // The lock ladder (idl/bayla_ladder.json): the pool is second, after the key that signs...
    ["propose_authority", "the ladder", LADDER, [SIGNER, NAMED], [...base58.decode(MORE)]],
    ["accept_authority", "the ladder", LADDER, [SIGNER, NAMED], []],
    ["propose_cap_raise", "the ladder", LADDER, [SIGNER, NAMED], u64(5)],
    ["cancel_cap_raise", "the ladder", LADDER, [SIGNER, NAMED], []],
    ["raise_wallet_cap", "the ladder", LADDER, [SIGNER, NAMED], u64(5)],
    ["declare_degraded", "the ladder", LADDER, [SIGNER, NAMED], []],
    // bayla-ladder NotifyReward: authority, pool, mint, the funder's account, the reward vault.
    // notify_reward: authority, pool, mint (said as the coin), the funder's account, the reward vault.
    ["notify_reward", "the ladder", LADDER, [SIGNER, NAMED, K(6), OTHER, K(5)], [...u64(5), ...u64(1)]],
    // ...first when nothing signs for it...
    ["execute_cap_raise", "the ladder", LADDER, [NAMED], []],
    ["sweep_orphaned_penalty", "the ladder", LADDER, [NAMED, OTHER, MORE], []],
    // ...and third when a new one is opened: payer, mint, pool.
    ["initialize_pool", "the ladder", LADDER, [SIGNER, OTHER, NAMED, MORE], [1, ...u64(1), ...u64(2), ...u64(3)]],
  ];
  it.each(cases)("%s names %s", (name, _label, programId, accounts, args) => {
    const a = describeInstruction({ programId, accounts, data: Uint8Array.from([...ixDisc(name), ...args]) });
    expect(a.decoded, a.say).toBe(true);
    expect(a.say).toContain(NAMED);
    expect(a.say).not.toContain(SIGNER);
    expect(a.say).not.toContain(OTHER);
  });

  it.each(cases)("%s without %s is raw, never a guess", (name, _label, programId, accounts, args) => {
    const place = accounts.indexOf(NAMED);
    const a = describeInstruction({ programId, accounts: accounts.slice(0, place), data: Uint8Array.from([...ixDisc(name), ...args]) });
    expect(a).toMatchObject({ decoded: false, kind: "unknown" });
  });
});

describe("a config transaction account is read whole, as a vault transaction is", () => {
  it("bytes left over after its actions make it unreadable", () => {
    const whole = b64(FX.transactions[37].data);
    expect(decodeTransactionAccount(whole).type).toBe("config");
    const longer = new Uint8Array(whole.length + 4);
    longer.set(whole);
    expect(decodeTransactionAccount(longer)).toMatchObject({ type: "unreadable", actions: [] });
  });

  it("an action it does not know still stops the decode with the rest shown raw", () => {
    const b = Buffer.from(FX.transactions[37].data, "base64");
    b[85] = 99; // the first action's tag, after the 81-byte head and the list's count
    const t = decodeTransactionAccount(Uint8Array.from(b));
    expect(t.type).toBe("config");
    expect(t.why).toMatch(/does not know/);
    expect(t.actions.at(-1)).toMatchObject({ decoded: false, kind: "unknown" });
  });
});

describe("a program row says only what was read of that program", () => {
  it("a program that points at another code account is not given the registry account's key or slot", async () => {
    const id = "EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT";
    const prog = FX.programs[id].program;
    const b = Buffer.from(prog.data, "base64");
    b.set(base58.decode(DEPLOYER), 4);
    const { fetchImpl } = chain({ override: { [id]: { ...prog, data: b.toString("base64") } } });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.programs[0]).toMatchObject({ matches_registry: false, upgrade_authority: null, upgrade_authority_read: false, last_deploy_slot: null });
    expect(q.programs[0].problems.join(" ")).toContain(DEPLOYER);
    expect(q.programs[0].problems.join(" ")).toContain(VENUE_PROGRAMS[0].programData);
  });

  it("an upgrade key that could not be read is unread, never 'no upgrade key'", async () => {
    const cp = FX.programs["7ghzbbmq59QEbdweSzM1ggpeBH1Q2CyxZg4Tr2x8Aso"].programData;
    const b = Buffer.from(cp.data, "base64").subarray(0, 20); // says a key follows, then ends
    expect(b[12]).toBe(1);
    const { fetchImpl } = chain({ override: { [cp.address]: { ...cp, data: Buffer.from(b).toString("base64") } } });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.programs[1]).toMatchObject({ upgrade_authority: null, upgrade_authority_read: false, matches_registry: false });
    expect(q.programs[1].problems.join(" ")).toMatch(/could not be read/);
    expect(q.programs[1].problems.join(" ")).not.toMatch(/no upgrade key/);
  });

  it.each([
    ["a code account cut to 12 bytes", (p) => p.programData, 12, /code account could not be read whole/],
    ["a code account cut to 2 bytes", (p) => p.programData, 2, /code account could not be read/],
    ["a program account cut before its code account's address ends", (p) => p.program, 20, /program account could not be read whole/],
  ])("%s is read, but not whole: never kept or cached as a whole answer", async (_shape, which, keep, said) => {
    // CodeRabbit (2026-12-10): a 12-byte code account was complete: true, so it was kept for two minutes and cached at the edge.
    const id = which(VENUE_PROGRAMS[1]);
    const entry = FX.programs[VENUE_PROGRAMS[1].program][id === VENUE_PROGRAMS[1].program ? "program" : "programData"];
    const cut = Buffer.from(entry.data, "base64").subarray(0, keep);
    const { fetchImpl, calls } = chain({ override: { [id]: { ...entry, data: Buffer.from(cut).toString("base64") } } });
    const r = respondR12();
    await handleVaultQueue({ method: "GET", headers: {}, query: {} }, r, { fetchImpl, env: ENV, nowMs: () => NOW });
    expect(r.body.programs[1]).toMatchObject({ read: true, matches_registry: false, complete: false });
    expect(r.body.programs[1].problems.join(" ")).toMatch(said);
    expect(r.headers["cache-control"]).toBe("private, no-store");
    const before = calls.length;
    await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW + RETRY_AFTER_MS });
    expect(calls.length).toBeGreaterThan(before);
  });

  it("a program account that points elsewhere is the chain's answer: a difference, kept whole", async () => {
    const prog = FX.programs[VENUE_PROGRAMS[1].program].program;
    const b = Buffer.from(prog.data, "base64");
    b.writeUInt32LE(3, 0); // a tag that is not "points at a code account"
    const { fetchImpl } = chain({ override: { [VENUE_PROGRAMS[1].program]: { ...prog, data: b.toString("base64") } } });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.programs[1]).toMatchObject({ matches_registry: false, complete: true });
    expect(q.programs[1].problems.join(" ")).toMatch(/does not point at a code account/);
  });

  it("a key read as none is read; a key read whole is read", async () => {
    const cp = FX.programs["7ghzbbmq59QEbdweSzM1ggpeBH1Q2CyxZg4Tr2x8Aso"].programData;
    const b = Buffer.from(cp.data, "base64");
    b[12] = 0;
    const { fetchImpl } = chain({ override: { [cp.address]: { ...cp, data: b.toString("base64") } } });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.programs[1]).toMatchObject({ upgrade_authority: null, upgrade_authority_read: true });
    expect(q.programs[0]).toMatchObject({ upgrade_authority: VAULT, upgrade_authority_read: true });
  });
});

describe("a proposal that is there but cannot be read is listed, never dropped", () => {
  it("a proposal account whose bytes are not a proposal is unreadable, not absent", async () => {
    const { fetchImpl } = chain({ override: { [FX.proposals[39].address]: { ...FX.proposals[39], rpcData: ["AAAA", "base64"] } } });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.queued.find((p) => p.index === 39)).toMatchObject({ status: "unreadable", can_still_run: true });
  });

  it("a node behind the multisig read cannot answer that a proposal is absent: the read asks one that is not behind", async () => {
    const { fetchImpl, calls } = chain({ lag: { url: ENV.SOLANA_RPC_URL, hide: [FX.proposals[39].address] } });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.queued.map((p) => p.index)).toEqual([18, 37, 39]);
    const proposals = calls.filter((c) => c.keys.includes(FX.proposals[39].address));
    expect(proposals.every((c) => c.minContextSlot === FX.slot)).toBe(true);
  });
});

describe("an approved proposal whose account to close or upgrade from is gone says so", () => {
  it("#18's buffer is gone: it is still queued, and it says what it is waiting on", async () => {
    const { fetchImpl } = chain();
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    const byIndex = Object.fromEntries(q.queued.map((p) => [p.index, p]));
    expect(byIndex[18]).toMatchObject({ status: "approved", can_still_run: true, blocked_by: ["7ZSMwH3NXcJE2Am2Xui2TnziDUz56orwqBKcHeVevHuD"] });
    expect(byIndex[37].blocked_by).toEqual([]);
    expect(byIndex[39].blocked_by).toEqual([]);
  });
});

describe("the read keeps to one deadline, inside the function's limit", () => {
  it("the server answers before the browser stops waiting, and both inside the function's limit", () => {
    const client = readFileSync(join(process.cwd(), "src/lib/solana/vaultQueue.ts"), "utf8");
    const browser = Number(client.match(/VAULT_QUEUE_TIMEOUT_MS = ([\d_]+)/)?.[1].replaceAll("_", ""));
    const limit = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8")).functions["api/vault-queue.js"].maxDuration * 1000;
    expect(client).toMatch(/AbortSignal\.timeout\(VAULT_QUEUE_TIMEOUT_MS\)/);
    expect(READ_DEADLINE_MS + 3_000).toBeLessThanOrEqual(browser); // room for the rate check and a cold start
    expect(browser).toBeLessThan(limit);
  });

  it("a read that runs past its deadline answers 502 itself, and the edge does not keep it", async () => {
    let t = NOW;
    const { fetchImpl } = chain({ onCall: () => { t += 3_000; } }); // every call takes 3 s
    const r = { headers: {}, statusCode: 0, body: null };
    r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
    r.status = (s) => { r.statusCode = s; return r; };
    r.json = (b) => { r.body = b; return r; };
    await handleVaultQueue({ method: "GET", headers: {}, query: {} }, r, { fetchImpl, env: ENV, nowMs: () => t });
    expect(r.statusCode).toBe(502);
    expect(r.headers["cache-control"]).toBe("private, no-store");
    expect(r.body.detail).toMatch(/time/);
    expect(t - NOW).toBeLessThanOrEqual(READ_DEADLINE_MS + 3_000);
  });

  it("an upstream that timed out once is not asked again in the same read", async () => {
    const { fetchImpl, calls } = chain({ hang: ENV.SOLANA_RPC_URL });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.state).toBe("ok");
    expect(calls.filter((c) => c.url === ENV.SOLANA_RPC_URL).length).toBeLessThanOrEqual(2); // the two first reads go out together
  });

  it("a 200 that is not JSON is a failed try: the next upstream is asked", async () => {
    const { fetchImpl } = chain({ garble: ENV.SOLANA_RPC_URL });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.state).toBe("ok");
    expect(q.queued.map((p) => p.index)).toEqual([18, 37, 39]);
  });

  it("past 100 proposals the reads go out together, and the count is 5 plus one per 100", async () => {
    const ms = Buffer.from(FX.multisig.data, "base64");
    ms.writeBigUInt64LE(101n, 78);
    let open = 0;
    let peak = 0;
    const firsts = new Set([proposalAddress(1), proposalAddress(101)]);
    const { fetchImpl, calls } = chain({
      override: { [FX.multisig.address]: { ...FX.multisig, data: ms.toString("base64") } },
      onCall: async ({ keys }) => {
        if (!keys.some((k) => firsts.has(k))) return;
        open += 1;
        peak = Math.max(peak, open);
        await new Promise((r) => setTimeout(r, 10));
        open -= 1;
      },
    });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.scanned).toEqual({ from: 1, to: 101 });
    expect(peak).toBe(2);
    expect(calls).toHaveLength(5 + 2);
  });
});

// The five reads, each told apart by a key only it asks for.
const BUFFER_18 = "7ZSMwH3NXcJE2Am2Xui2TnziDUz56orwqBKcHeVevHuD";
const READS = {
  // The vault's rules: alone at the end, with the chain's clock at the start.
  multisig: (keys) => keys[0] === MULTISIG && keys.slice(1).every((k) => k === CLOCK),
  programs: (keys) => keys.includes(VENUE_PROGRAMS[0].program),
  proposals: (keys) => keys.includes(FX.proposals[39].address),
  transactions: (keys) => keys.includes(FX.transactions[39].address),
  targets: (keys) => keys.includes(BUFFER_18),
};

describe("an answer that does not fit what was asked is that upstream failing: the next one is asked", () => {
  // Each check runs inside the retry, so a node that answers 200 with the wrong thing costs one try,
  // never the read. The five reads, and six ways a node can answer one of them wrongly.
  const MANGLES = {
    'an empty list, {"value":[]}': () => ({ value: [] }),
    "one account too many": (r) => ({ ...r, value: [...r.value, null] }),
    "no slot": (r) => ({ value: r.value }),
    "entries that are not accounts": (r) => ({ ...r, value: r.value.map(() => ({})) }),
    "data in another encoding than asked": (r) => ({ ...r, value: r.value.map((v) => v && { ...v, data: [v.data[0], "base58"] }) }),
    "a slot older than it was asked for, where nothing exists yet": (r, c) => ({ context: { slot: c.minContextSlot - 1 }, value: r.value.map(() => null) }),
  };
  // A node can only answer older than asked for a read that asks a slot (the ones after the first
  // two), and #18's buffer is gone, so there is no target data to send in another encoding.
  const cases = Object.keys(READS).flatMap((read) => Object.keys(MANGLES).map((how) => [read, how]))
    .filter(([read, how]) => !(how.startsWith("a slot older") && (read === "multisig" || read === "programs")))
    .filter(([read, how]) => !(how.startsWith("data in another") && read === "targets"));

  it.each(cases)("the %s read answered with %s: the fallback answers it, and the page reads the same", async (read, how) => {
    const right = await readVaultQueue({ fetchImpl: serveChain().fetchImpl, env: ENV, nowMs: () => NOW });
    __resetVaultQueue();
    const wrong = []; // whether each wrong answer really differs (a throw here would read as the node failing)
    const { fetchImpl, calls } = serveChain({
      mangle: {
        url: ENV.SOLANA_RPC_URL,
        fn: (r, c) => {
          if (!READS[read](c.keys)) return r;
          const out = MANGLES[how](r, c);
          wrong.push(JSON.stringify(out) !== JSON.stringify(r));
          return out;
        },
      },
    });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(wrong).toEqual([true]); // asked once, answered wrongly, never asked again
    expect(q).toEqual(right);
    expect(calls.some((c) => c.url !== ENV.SOLANA_RPC_URL && READS[read](c.keys))).toBe(true);
  });

  it("when every upstream answers in another encoding, the read fails and says so: nothing is read as unreadable", async () => {
    const { fetchImpl } = serveChain({ override: { [FX.proposals[39].address]: { ...FX.proposals[39], rpcData: ["AAAA", "base58"] } } });
    const r = { headers: {}, statusCode: 0, body: null };
    r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
    r.status = (s) => { r.statusCode = s; return r; };
    r.json = (b) => { r.body = b; return r; };
    await handleVaultQueue({ method: "GET", headers: {}, query: {} }, r, { fetchImpl, env: ENV, nowMs: () => NOW });
    expect(r.statusCode).toBe(502);
    expect(r.headers["cache-control"]).toBe("private, no-store");
    expect(r.body.detail).toMatch(/not an account/);
  });
});

describe("the programs and the queue are read side by side: one failing never takes the other's answer", () => {
  /**
   * A chain where every upstream fails one read and answers the rest. 503 marks each upstream
   * failed for the rest of the read; a JSON-RPC error is the chain's answer to that call alone.
   */
  const RPC_ERROR = JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "Invalid params" } }); // the chain's own answer
  const down = (read, how = "503", opts = {}) =>
    serveChain({
      ...opts,
      fn: (impl) => async (url, init) =>
        READS[read](JSON.parse(init.body).params[0]) ? (how === "503" ? new Response("upstream down", { status: 503 }) : new Response(RPC_ERROR, { status: 200 })) : impl(url, init),
    });
  const respond = () => {
    const r = { headers: {}, statusCode: 0, body: null };
    r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
    r.status = (s) => { r.statusCode = s; return r; };
    r.json = (b) => { r.body = JSON.parse(JSON.stringify(b)); return r; };
    return r;
  };
  const GET = { method: "GET", headers: {}, query: {} };
  const NOT_READ = (p) => ({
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
  });
  /** The vault's multisig when it was not read: every rule it would state is null, so it is never green. */
  const NOT_READ_MULTISIG = {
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

  it.each(["multisig", "proposals", "transactions", "targets"])("the %s read fails: the queue is unread, and the four program rows are the ones read", async (read) => {
    const right = JSON.parse(JSON.stringify(await readVaultQueue({ fetchImpl: serveChain().fetchImpl, env: ENV, nowMs: () => NOW })));
    __resetVaultQueue();
    const r = respond();
    await handleVaultQueue(GET, r, { fetchImpl: down(read).fetchImpl, env: ENV, nowMs: () => NOW });
    expect(r.statusCode).toBe(502);
    expect(r.headers["cache-control"]).toBe("private, no-store");
    expect(r.body.state).toBe("unread");
    expect(r.body.programs).toEqual(right.programs);
    expect(r.body.programs.every((p) => p.read && p.matches_registry)).toBe(true);
    // The vault's own rules are their own read: kept when the multisig was read (as read at the
    // start, not checked again at the end), not read when it was not.
    expect(r.body.multisig).toEqual(read === "multisig" ? NOT_READ_MULTISIG : { ...right.multisig, checked_at_end: false });
  });

  it("the chain answers the programs read with an error: the queue is still answered, each program row says not read, and nothing keeps it past the half-minute back-off", async () => {
    const { fetchImpl, calls } = down("programs", "rpc error");
    const r = respond();
    await handleVaultQueue(GET, r, { fetchImpl, env: ENV, nowMs: () => NOW });
    expect(r.statusCode).toBe(200);
    expect(r.body.queued.map((p) => p.index)).toEqual([18, 37, 39]);
    expect(r.body.programs).toEqual(VENUE_PROGRAMS.map(NOT_READ));
    expect(r.headers["cache-control"]).toBe("private, no-store"); // the edge does not keep a half read
    const before = calls.length;
    await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW + RETRY_AFTER_MS });
    expect(calls.length).toBeGreaterThan(before); // nor does this instance past RETRY_AFTER_MS: the next visitor then reads again
  });

  it("every upstream answers 503 to the programs read: that read alone fails, and the queue is still read from the same upstreams", async () => {
    const r = respond();
    await handleVaultQueue(GET, r, { fetchImpl: down("programs").fetchImpl, env: ENV, nowMs: () => NOW });
    expect(r.statusCode).toBe(200);
    expect(r.body.queued.map((p) => p.index)).toEqual([18, 37, 39]);
    expect(r.body.multisig.read).toBe(true);
    expect(r.body.programs).toEqual(VENUE_PROGRAMS.map(NOT_READ));
    expect(r.headers["cache-control"]).toBe("private, no-store");
  });

  it("the programs read spends 9.6 s of the 10 s failing: the queue, asked at the same time, is still read", async () => {
    let t = NOW;
    let asked;
    let rulesReads = 0;
    const lastAsked = new Promise((ok) => { asked = ok; });
    const timers = [];
    // The queue's last read is the multisig read again after the scan. Read one after the other,
    // it is never asked while the programs read is out: wait 1 s at most.
    const later = () => new Promise((ok) => timers.push(setTimeout(ok, 1_000)));
    const { fetchImpl } = serveChain({
      fn: (impl) => async (url, init) => {
        const keys = JSON.parse(init.body).params[0];
        if (READS.multisig(keys) && ++rulesReads === 2) asked();
        if (!READS.programs(keys)) return impl(url, init);
        await Promise.race([lastAsked, later()]);
        t += 4_800; // each upstream times out on it
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      },
    });
    const r = respond();
    try {
      await handleVaultQueue(GET, r, { fetchImpl, env: ENV, nowMs: () => t });
    } finally {
      timers.forEach(clearTimeout);
    }
    expect(t - NOW).toBe(9_600);
    expect(r.statusCode).toBe(200);
    expect(r.body.queued.map((p) => p.index)).toEqual([18, 37, 39]);
    expect(r.body.programs).toEqual(VENUE_PROGRAMS.map(NOT_READ));
  });

  it("the multisig says its wait was cut, and the proposals read fails: the 502 still says the vault's rules as read", async () => {
    const ms = Buffer.from(FX.multisig.data, "base64");
    ms.writeUInt32LE(3_600, 74); // the wait after approval, cut from 2 days to 1 hour
    const override = { [FX.multisig.address]: { ...FX.multisig, data: ms.toString("base64") } };
    const right = JSON.parse(JSON.stringify(await readVaultQueue({ fetchImpl: serveChain({ override }).fetchImpl, env: ENV, nowMs: () => NOW })));
    expect(right.multisig).toMatchObject({ read: true, time_lock_secs: 3_600, matches_registry: false, problems: ["The wait is 1 hour. Our record says 48 hours."] });
    __resetVaultQueue();
    const r = respond();
    await handleVaultQueue(GET, r, { fetchImpl: down("proposals", "503", { override }).fetchImpl, env: ENV, nowMs: () => NOW });
    expect(r.statusCode).toBe(502);
    expect(r.body.state).toBe("unread");
    expect(r.body.multisig).toEqual({ ...right.multisig, checked_at_end: false });
  });

  it("a multisig account that is not a Squads multisig is not read: none of its rules are said", async () => {
    const r = respond();
    const override = { [FX.multisig.address]: { ...FX.multisig, data: Buffer.alloc(100).toString("base64") } };
    await handleVaultQueue(GET, r, { fetchImpl: serveChain({ override }).fetchImpl, env: ENV, nowMs: () => NOW });
    expect(r.statusCode).toBe(502);
    expect(r.body.multisig).toEqual(NOT_READ_MULTISIG);
    expect(r.body.programs.every((p) => p.read && p.matches_registry)).toBe(true);
  });

  it("nothing could be read: 502, and still the four program rows, each not read", async () => {
    const r = respond();
    await handleVaultQueue(GET, r, { fetchImpl: serveChain({ fail: true }).fetchImpl, env: ENV, nowMs: () => NOW });
    expect(r.statusCode).toBe(502);
    expect(r.body.programs).toEqual(VENUE_PROGRAMS.map(NOT_READ));
    expect(r.body.multisig).toEqual(NOT_READ_MULTISIG);
  });
});

describe("the vault's rules are read again after the scan: a queue is judged only by the rules it was read under", () => {
  const respond = () => {
    const r = { headers: {}, statusCode: 0, body: null };
    r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
    r.status = (s) => { r.statusCode = s; return r; };
    r.json = (b) => { r.body = JSON.parse(JSON.stringify(b)); return r; };
    return r;
  };
  const msWith = (edit) => {
    const b = Buffer.from(FX.multisig.data, "base64");
    edit(b);
    return { ...FX.multisig, data: b.toString("base64") };
  };
  const changes = [
    ["its wait is cut to 1 hour", (b) => b.writeUInt32LE(3_600, 74)],
    ["a new proposal is made", (b) => b.writeBigUInt64LE(b.readBigUInt64LE(78) + 1n, 78)],
    ["every proposal so far is made stale", (b) => b.writeBigUInt64LE(b.readBigUInt64LE(78), 86)],
  ];

  it.each(changes)("the multisig changes while the queue is read (%s): the queue is not said, the newer rules are, and nothing keeps it past the half-minute back-off", async (_name, edit) => {
    const override = { [MULTISIG]: msWith(edit) };
    const right = JSON.parse(JSON.stringify(await readVaultQueue({ fetchImpl: serveChain({ override }).fetchImpl, env: ENV, nowMs: () => NOW })));
    __resetVaultQueue();
    const later = serveChain({ override });
    let n = 0;
    const { fetchImpl, calls } = serveChain({
      fn: (impl) => async (url, init) => (READS.multisig(JSON.parse(init.body).params[0]) && ++n > 1 ? later.fetchImpl(url, init) : impl(url, init)),
    });
    const r = respond();
    await handleVaultQueue({ method: "GET", headers: {}, query: {} }, r, { fetchImpl, env: ENV, nowMs: () => NOW });
    expect(r.statusCode).toBe(502);
    expect(r.headers["cache-control"]).toBe("private, no-store");
    expect(r.body.detail).toBe("the vault changed while its queue was read");
    expect(r.body.queued).toBeUndefined();
    expect(r.body.multisig).toEqual(right.multisig);
    const before = calls.length;
    await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW + RETRY_AFTER_MS });
    expect(calls.length).toBeGreaterThan(before); // past RETRY_AFTER_MS the next visitor reads again
  });

  it("the rules are read again from the slot of the last read on, and when they have not changed the queue is said", async () => {
    const { fetchImpl, calls } = chain();
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.state).toBe("ok");
    expect(q.queued.map((p) => p.index)).toEqual([18, 37, 39]);
    const reads = calls.filter((c) => READS.multisig(c.keys));
    expect(reads).toHaveLength(2);
    expect(reads[1].minContextSlot).toBe(FX.slot);
    expect(calls.at(-1)).toBe(reads[1]); // after every read the queue was judged from
  });
});

describe("a refresh is bounded: a budget of tries, retries included, and nothing still running when it settles", () => {
  const RPC_ERROR = JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "Invalid params" } }); // the chain's own answer
  const msAt = (index) => {
    const b = Buffer.from(FX.multisig.data, "base64");
    b.writeBigUInt64LE(BigInt(index), 78);
    return { [MULTISIG]: { ...FX.multisig, data: b.toString("base64") } };
  };

  it("a vault at the scan cap that every upstream fails makes no more tries than the budget, retries included", async () => {
    // Three upstreams, ten proposal batches sent together: each batch would try all three (32 tries in all).
    const env = { SOLANA_RPC_URL: "https://rpc.test", SOLANA_RPC_URL_FALLBACK: "https://rpc2.test" };
    let tries = 0;
    const { fetchImpl } = serveChain({
      override: msAt(1_000),
      fn: (impl) => async (url, init) => {
        tries += 1;
        return JSON.parse(init.body).params[0].length === 100 ? new Response("upstream down", { status: 503 }) : impl(url, init);
      },
    });
    await expect(readVaultQueue({ fetchImpl, env, nowMs: () => NOW })).rejects.toThrow();
    expect(tries).toBeLessThanOrEqual(30);
    expect(MAX_TRIES).toBe(30);
  });

  it("a batch that fails waits for the batches sent with it, and they start no new try: nothing is still running when the refresh settles", async () => {
    const last = proposalAddress(101);
    let open = 0;
    let lastTries = 0;
    let release;
    const gate = new Promise((ok) => { release = ok; });
    const { fetchImpl } = serveChain({
      override: msAt(101),
      fn: (impl) => async (url, init) => {
        const keys = JSON.parse(init.body).params[0];
        if (keys.length === 100) return new Response(RPC_ERROR, { status: 200 }); // the chain's own error: the read fails now
        if (keys[0] === last) {
          lastTries += 1;
          open += 1;
          await gate;
          open -= 1;
          return new Response("upstream down", { status: 503 }); // on its own, this would move on to the next upstream
        }
        return impl(url, init);
      },
    });
    let openWhenSettled = null;
    const read = readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW })
      .then(() => "read", (e) => e.message)
      .finally(() => { openWhenSettled = open; });
    await new Promise((ok) => setTimeout(ok, 20));
    release();
    expect(await read).toMatch(/the chain answered an error/);
    await new Promise((ok) => setTimeout(ok, 20)); // a batch still running would try its next upstream now
    expect(openWhenSettled).toBe(0);
    expect(lastTries).toBe(1);
  });
});

describe("when each part was read, and what the read leaves behind", () => {
  const S = FX.slot;
  const GET = { method: "GET", headers: {}, query: {} };
  const respond = () => {
    const r = { headers: {}, statusCode: 0, body: null };
    r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
    r.status = (s) => { r.statusCode = s; return r; };
    r.json = (b) => { r.body = JSON.parse(JSON.stringify(b)); return r; };
    return r;
  };

  it("the answer's slot is its last read's; the proposals' slot and the rules' second read are said apart", async () => {
    // Each read answered at its own slot, as a live chain moves on between them.
    let rules = 0;
    const { fetchImpl } = serveChain({
      slotOf: ({ keys }) =>
        READS.multisig(keys) ? (++rules === 1 ? S : S + 4) : READS.proposals(keys) ? S + 1 : READS.transactions(keys) ? S + 2 : READS.targets(keys) ? S + 3 : S,
    });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.state).toBe("ok");
    expect(q.slot).toBe(S + 4);
    expect(q.proposals_slots).toEqual({ from: S + 1, to: S + 1 }); // one batch: the list is as the proposals stood here
    expect(q.multisig).toMatchObject({ read_slot: S + 4, checked_at_end: true, matches_registry: true });
  });

  it("proposals read in batches that answer at different slots: the answer says the range, not one slot", async () => {
    // 150 transactions: two proposal batches, the second answered a slot later than the first.
    const b = Buffer.from(FX.multisig.data, "base64");
    b.writeBigUInt64LE(150n, 78);
    const { fetchImpl } = serveChain({
      override: { [MULTISIG]: { ...FX.multisig, data: b.toString("base64") } },
      slotOf: ({ keys }) => (READS.multisig(keys) && !later ? ((later = true), S) : keys.includes(proposalAddress(101)) ? S + 2 : READS.proposals(keys) ? S + 1 : S + 2),
    });
    let later = false;
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.state).toBe("ok");
    expect(q.scanned).toEqual({ from: 1, to: 150 });
    expect(q.proposals_slots).toEqual({ from: S + 1, to: S + 2 });
    expect(q.slot).toBe(S + 2);
  });

  it("a vault with no transaction yet: no proposal to read, and the list stands at the multisig's own slot", async () => {
    const b = Buffer.from(FX.multisig.data, "base64");
    b.writeBigUInt64LE(0n, 78);
    b.writeBigUInt64LE(0n, 86);
    const { fetchImpl } = serveChain({ override: { [MULTISIG]: { ...FX.multisig, data: b.toString("base64") } } });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.state).toBe("ok");
    expect(q.queued).toEqual([]);
    expect(q.proposals_slots).toEqual({ from: S, to: S });
  });

  it("the rules could not be read again at the end: the 502 says them as read at the start, and not checked again", async () => {
    let rules = 0;
    const { fetchImpl } = serveChain({
      fn: (impl) => async (url, init) => (READS.multisig(JSON.parse(init.body).params[0]) && ++rules > 1 ? new Response("upstream down", { status: 503 }) : impl(url, init)),
    });
    const r = respond();
    await handleVaultQueue(GET, r, { fetchImpl, env: ENV, nowMs: () => NOW });
    expect(r.statusCode).toBe(502);
    expect(r.body.queued).toBeUndefined();
    expect(r.body.multisig).toMatchObject({ read: true, matches_registry: true, read_slot: S, checked_at_end: false });
    expect(r.body.read_at).toBe(NOW);
  });

  it("a 503's body is let go before the refresh settles: letting it go is part of the read", async () => {
    let release;
    const gate = new Promise((ok) => { release = ok; });
    let letGo = false;
    const { fetchImpl } = serveChain({
      fn: (impl) => async (url, init) =>
        url === ENV.SOLANA_RPC_URL && READS.programs(JSON.parse(init.body).params[0])
          ? new Response(new ReadableStream({ cancel: () => gate.then(() => { letGo = true; }) }), { status: 503 })
          : impl(url, init),
    });
    let settled = false;
    const read = readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW }).finally(() => { settled = true; });
    await new Promise((ok) => setTimeout(ok, 20));
    expect(settled).toBe(false);
    release();
    const q = await read;
    expect(letGo).toBe(true);
    expect(q.state).toBe("ok");
    expect(q.programs.every((p) => p.read)).toBe(true);
  });

  it("a body that is never let go does not hold the read past its deadline", async () => {
    let t = NOW;
    let rules = 0;
    const { fetchImpl } = serveChain({
      fn: (impl) => async (url, init) => {
        const keys = JSON.parse(init.body).params[0];
        if (url === ENV.SOLANA_RPC_URL && READS.programs(keys)) return new Response(new ReadableStream({ cancel: () => new Promise(() => {}) }), { status: 503 });
        const res = await impl(url, init);
        if (READS.multisig(keys) && ++rules === 2) t = NOW + READ_DEADLINE_MS; // the queue's last read answers as the deadline comes
        return res;
      },
    });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => t });
    expect(q.state).toBe("ok");
  });

  it("an upstream that answers with a redirect is that upstream failing: the read never follows it", async () => {
    const { createServer } = await import("node:http");
    const { fetchImpl: answer } = serveChain();
    let followed = 0;
    const server = createServer(async (req, res) => {
      let body = "";
      for await (const c of req) body += c;
      if (req.url === "/moved") {
        res.writeHead(307, { Location: "/elsewhere" });
        return res.end();
      }
      if (req.url === "/elsewhere") followed += 1;
      const a = await answer("https://rpc.test", { method: "POST", body });
      res.writeHead(a.status, { "Content-Type": "application/json" });
      res.end(await a.text());
    });
    await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const q = await readVaultQueue({ fetchImpl: globalThis.fetch, env: { SOLANA_RPC_URL: `${base}/moved`, SOLANA_RPC_URL_FALLBACK: `${base}/ok` }, nowMs: () => NOW });
      expect(q.state).toBe("ok");
      expect(followed).toBe(0);
    } finally {
      server.close();
    }
  });
});

describe("the reader's share of the chain: a failed read is not tried again at once, and refreshes keep to one budget", () => {
  const GET = { method: "GET", headers: {}, query: {} };
  const respond = () => {
    const r = { headers: {}, statusCode: 0, body: null };
    r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
    r.status = (s) => { r.statusCode = s; return r; };
    r.json = (b) => { r.body = JSON.parse(JSON.stringify(b)); return r; };
    return r;
  };
  const ask = async (deps) => {
    const r = respond();
    await handleVaultQueue(GET, r, { env: ENV, ...deps });
    return r;
  };

  it("a failed read is the answer for half a minute: a request inside it makes no chain call, and says the first read's time", async () => {
    expect(RETRY_AFTER_MS).toBe(30_000);
    const { fetchImpl } = chain({ fail: true });
    let t = NOW;
    const first = await ask({ fetchImpl, nowMs: () => t });
    expect(first.statusCode).toBe(502);
    const n = fetchImpl.mock.calls.length;
    expect(n).toBeGreaterThan(0);
    t = NOW + RETRY_AFTER_MS - 1;
    const again = await ask({ fetchImpl, nowMs: () => t });
    expect(again.statusCode).toBe(502);
    expect(again.headers["cache-control"]).toBe("private, no-store");
    expect(fetchImpl.mock.calls.length).toBe(n);
    expect(again.body.read_at).toBe(first.body.read_at);
    t = NOW + RETRY_AFTER_MS;
    await ask({ fetchImpl, nowMs: () => t });
    expect(fetchImpl.mock.calls.length).toBeGreaterThan(n);
  });

  it("a half read is kept for the same half minute, not for the minutes a whole one is", async () => {
    const { fetchImpl } = serveChain({
      fn: (impl) => vi.fn(async (url, init) => (READS.programs(JSON.parse(init.body).params[0]) ? new Response("upstream down", { status: 503 }) : impl(url, init))),
    });
    let t = NOW;
    const first = await ask({ fetchImpl, nowMs: () => t });
    expect(first.statusCode).toBe(200);
    expect(first.body.programs.every((p) => !p.read)).toBe(true);
    const n = fetchImpl.mock.calls.length;
    t = NOW + RETRY_AFTER_MS - 1;
    const again = await ask({ fetchImpl, nowMs: () => t });
    expect(fetchImpl.mock.calls.length).toBe(n);
    expect(again.body).toEqual(first.body);
    expect(again.headers["cache-control"]).toBe("private, no-store");
    t = NOW + RETRY_AFTER_MS;
    await ask({ fetchImpl, nowMs: () => t });
    expect(fetchImpl.mock.calls.length).toBeGreaterThan(n);
  });

  it("a refresh takes one token from the budget every instance shares; a request that finds an answer, or joins a read already running, takes none", async () => {
    const mayRefresh = vi.fn(async () => true);
    const { fetchImpl } = chain();
    let t = NOW;
    await Promise.all([ask({ fetchImpl, nowMs: () => t, mayRefresh }), ask({ fetchImpl, nowMs: () => t, mayRefresh })]);
    t = NOW + CACHE_MS - 1;
    await ask({ fetchImpl, nowMs: () => t, mayRefresh });
    expect(mayRefresh).toHaveBeenCalledTimes(1);
  });

  it("with no token left, no chain call is made, nothing is said as read, and that answer is kept for the half minute too", async () => {
    const mayRefresh = vi.fn(async () => false);
    const { fetchImpl } = chain();
    const r = await ask({ fetchImpl, nowMs: () => NOW, mayRefresh });
    expect(r.statusCode).toBe(502);
    expect(r.headers["cache-control"]).toBe("private, no-store");
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(r.body.programs.every((p) => !p.read)).toBe(true);
    expect(r.body.multisig.read).toBe(false);
    expect(r.body.read_at).toBe(NOW);
    await ask({ fetchImpl, nowMs: () => NOW + RETRY_AFTER_MS - 1, mayRefresh });
    expect(mayRefresh).toHaveBeenCalledTimes(1);
  });

  it("the budget: a few refreshes a minute, every instance together, in a bucket of its own", async () => {
    takeGlobalToken.mockClear();
    await ask({ fetchImpl: chain().fetchImpl, nowMs: () => NOW });
    expect(takeGlobalToken).toHaveBeenCalledTimes(1);
    expect(takeGlobalToken).toHaveBeenCalledWith({ limit: REFRESHES_PER_MIN, windowSec: 60, identifier: "vault-queue-refresh" });
    // A refresh makes at most MAX_TRIES calls: this reader's most, a minute, of the upstreams /api/solrpc shares.
    expect(REFRESHES_PER_MIN * MAX_TRIES).toBeLessThanOrEqual(180);
  });
});

// ── Round 12: the independent read at 390 and CodeRabbit's review of 04afaeaa4 ──────────────

/** A vault transaction account whose message holds no instruction (and no lookup), as Squads accepts one. */
function emptyVaultTx(data) {
  const b = Buffer.from(data, "base64");
  let o = 8 + 32 + 32 + 8 + 1 + 1 + 1; // discriminator, multisig, creator, index, bump, vault index, vault bump
  o += 4 + b.readUInt32LE(o); // ephemeral signer bumps
  o += 3; // num_signers, num_writable_signers, num_writable_non_signers
  o += 4 + 32 * b.readUInt32LE(o); // account keys
  return Buffer.concat([b.subarray(0, o), Buffer.alloc(8)]).toString("base64"); // no instruction, no lookup
}
/** The fixture's proposal `i` with its status tag set (0 draft, 1 active, 3 approved), timestamp kept. */
function proposalWithStatus(i, tag) {
  const p = FX.proposals[i];
  const b = Buffer.from(p.data, "base64");
  b[48] = tag;
  return { [p.address]: { ...p, data: b.toString("base64") } };
}
/** The fixture's multisig with its wait and stale index set. */
function multisigWith({ timeLock, stale } = {}) {
  const b = Buffer.from(FX.multisig.data, "base64");
  if (timeLock !== undefined) b.writeUInt32LE(timeLock, 74);
  if (stale !== undefined) b.writeBigUInt64LE(BigInt(stale), 86);
  return { ...FX.multisig, data: b.toString("base64") };
}
const respondR12 = () => {
  const r = { headers: {}, statusCode: 0, body: null };
  r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
  r.status = (s) => { r.statusCode = s; return r; };
  r.json = (b) => { r.body = JSON.parse(JSON.stringify(b)); return r; };
  r.end = () => r;
  return r;
};

describe("an empty vault transaction is one unreadable row, never the whole queue's undoing", () => {
  it("decodes as unreadable: it holds no instruction", () => {
    const t = decodeTransactionAccount(b64(emptyVaultTx(FX.transactions[39].data)));
    expect(t).toEqual({ type: "unreadable", actions: [], why: "it holds no instruction" });
  });

  it("the rest of the queue is still read and said", async () => {
    const tx = FX.transactions[39];
    const { fetchImpl } = chain({ override: { [tx.address]: { ...tx, data: emptyVaultTx(tx.data) } } });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.state).toBe("ok");
    expect(q.queued.map((p) => p.index)).toEqual([18, 37, 39]);
    expect(q.queued.find((p) => p.index === 39)).toMatchObject({ type: "unreadable", why_unreadable: "it holds no instruction", actions: [] });
    expect(q.queued.find((p) => p.index === 18).actions.length).toBeGreaterThan(0);
  });
});

describe("the last re-read of the vault's rules comes back as junk: the rules first read stay", () => {
  const junk = { ...FX.multisig, data: Buffer.alloc(60, 7).toString("base64") };
  const cut = multisigWith({ timeLock: 3_600 });

  it("a cut wait already read is still said, as not checked again, and the reason never claims a change", async () => {
    let reads = 0;
    const { fetchImpl } = serveChain({
      override: { [MULTISIG]: cut },
      fn: (impl) => async (url, init) => {
        const keys = JSON.parse(init.body).params[0];
        if (READS.multisig(keys) && ++reads === 2) return impl(url, init).then(async (res) => {
          const j = await res.json();
          j.result.value[0] = { ...j.result.value[0], data: [junk.data, "base64"] };
          return new Response(JSON.stringify(j), { status: 200 });
        });
        return impl(url, init);
      },
    });
    const r = respondR12();
    await handleVaultQueue({ method: "GET", headers: {}, query: {} }, r, { fetchImpl, env: ENV, nowMs: () => NOW });
    expect(r.statusCode).toBe(502);
    expect(r.body.multisig).toMatchObject({ read: true, time_lock_secs: 3_600, checked_at_end: false, read_slot: FX.slot, problems: ["The wait is 1 hour. Our record says 48 hours."] });
    expect(r.body.detail).toBe("the vault's rules could not be read again at the end of the check");
    expect(r.body.detail).not.toMatch(/changed/);
  });
});

describe("a program row trusts a code account only from the loader", () => {
  it("a code account another program owns is a mismatch, and its key and slot are not read", async () => {
    const pd = FX.programs[VENUE_PROGRAMS[0].program].programData;
    const { fetchImpl } = chain({ override: { [pd.address]: { ...pd, owner: SQUADS_PROGRAM } } });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.programs[0]).toMatchObject({ read: true, matches_registry: false, upgrade_authority: null, upgrade_authority_read: false, last_deploy_slot: null });
    expect(q.programs[0].problems).toEqual([`Its code account is owned by ${SQUADS_PROGRAM}, not the upgradeable loader.`]);
    expect(q.programs.slice(1).every((p) => p.matches_registry)).toBe(true);
  });
});

describe("an upgrade key that could not be decoded is not a whole answer", () => {
  it("not kept for the long window, and never at the edge: a later read may decode it", async () => {
    const cp = FX.programs["7ghzbbmq59QEbdweSzM1ggpeBH1Q2CyxZg4Tr2x8Aso"].programData;
    const short = Buffer.from(cp.data, "base64").subarray(0, 20).toString("base64");
    const { fetchImpl, calls } = chain({ override: { [cp.address]: { ...cp, data: short } } });
    let t = NOW;
    const r = respondR12();
    await handleVaultQueue({ method: "GET", headers: {}, query: {} }, r, { fetchImpl, env: ENV, nowMs: () => t });
    expect(r.statusCode).toBe(200);
    expect(r.body.programs[1]).toMatchObject({ read: true, upgrade_authority_read: false, complete: false });
    expect(r.headers["cache-control"]).toBe("private, no-store");
    const before = calls.length;
    t = NOW + RETRY_AFTER_MS;
    await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => t });
    expect(calls.length).toBeGreaterThan(before); // read again after the half-minute, not after CACHE_MS
  });
});

describe("an upstream that says it is unhealthy (-32005) is that upstream failing", () => {
  it("the next upstream is asked, and the queue is read", async () => {
    const unhealthy = JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32005, message: "Node is unhealthy" } });
    const { fetchImpl, calls } = serveChain({ fn: (impl) => vi.fn(async (url, init) => (url === ENV.SOLANA_RPC_URL ? new Response(unhealthy, { status: 200 }) : impl(url, init))) });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.state).toBe("ok");
    expect(q.queued.map((p) => p.index)).toEqual([18, 37, 39]);
    expect(new Set(fetchImpl.mock.calls.map(([u]) => u))).toEqual(new Set([ENV.SOLANA_RPC_URL, "https://api.mainnet-beta.solana.com"]));
    expect(calls.length).toBeGreaterThan(0);
  });
});

describe("a body cut off at the size cap is let go through its reader, and that is waited for too", () => {
  it("the refresh does not settle while the reader's cancel is still running", async () => {
    let release;
    const gate = new Promise((ok) => { release = ok; });
    let letGo = false;
    const huge = new Uint8Array(2_000_001);
    const { fetchImpl } = serveChain({
      fn: (impl) => async (url, init) =>
        url === ENV.SOLANA_RPC_URL && READS.programs(JSON.parse(init.body).params[0])
          ? new Response(new ReadableStream({ pull: (c) => c.enqueue(huge), cancel: () => gate.then(() => { letGo = true; }) }), { status: 200 })
          : impl(url, init),
    });
    let settled = false;
    const read = readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW }).finally(() => { settled = true; });
    await new Promise((ok) => setTimeout(ok, 20));
    expect(settled).toBe(false);
    release();
    const q = await read;
    expect(letGo).toBe(true);
    expect(q.state).toBe("ok");
    expect(q.programs.every((p) => p.read)).toBe(true);
  });
});

describe("the programs are read from the vault's own slot on, and dated by their own read", () => {
  it("an answer from before the vault's first read is never kept for the programs: they are read again from its slot, so an old upgrade key is never shown", async () => {
    const env = { SOLANA_RPC_URL: "https://rpc.test" };
    // The keyed node lags 50 slots on the programs, where the first program does not exist yet.
    const { fetchImpl, calls } = chain({ lag: { url: env.SOLANA_RPC_URL, hide: [VENUE_PROGRAMS[0].program] } });
    const q = await readVaultQueue({ fetchImpl, env, nowMs: () => NOW });
    const programsCalls = calls.filter((c) => c.keys.includes(VENUE_PROGRAMS[0].program));
    expect(programsCalls[0].minContextSlot).toBeUndefined(); // asked at once, beside the vault (a cold instance has no floor)
    expect(programsCalls.slice(1).every((c) => c.minContextSlot === FX.slot)).toBe(true);
    expect(q.programs.every((p) => p.read && p.matches_registry)).toBe(true);
    expect(q.programs_slot).toBe(FX.slot);
  });

  it("the vault's first read runs out the read's time on every upstream: the programs, asked at once, are still in the 502", async () => {
    // CodeRabbit (2026-12-10): the programs waited on that read, so by the time it failed there was no time left to ask them.
    let t = NOW;
    const { fetchImpl } = serveChain({
      fn: (impl) => async (url, init) => {
        if (READS.multisig(JSON.parse(init.body).params[0])) {
          t += READ_DEADLINE_MS / 2; // each try takes half the read's time, then times out
          throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        }
        return impl(url, init);
      },
    });
    const r = respondR12();
    await handleVaultQueue({ method: "GET", headers: {}, query: {} }, r, { fetchImpl, env: ENV, nowMs: () => t });
    expect(r.statusCode).toBe(502);
    expect(r.body.multisig.read).toBe(false);
    expect(r.body.programs.every((p) => p.read && p.matches_registry)).toBe(true);
    expect(r.body.programs_slot).toBe(FX.slot);
  });

  it("their own time, not the time the whole read ended", async () => {
    let t = NOW;
    let rules = 0;
    const { fetchImpl } = chain({
      onCall: ({ keys }) => {
        if (READS.multisig(keys) && ++rules === 2) t = NOW + 5_000; // the end of the read, five seconds on
      },
    });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => t });
    expect(q.programs_read_at).toBe(NOW);
    expect(q.read_at).toBe(NOW + 5_000);
  });

  it("never older than what this instance already showed: the vault and its queue, and the programs", async () => {
    let behind = false;
    const { fetchImpl, calls } = chain({ slotOf: () => (behind ? FX.slot - 10 : FX.slot) });
    let t = NOW;
    const first = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => t });
    expect(first.programs_slot).toBe(FX.slot);
    behind = true; // every node now answers from ten slots back
    t = NOW + CACHE_MS;
    const n = calls.length;
    const err = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => t }).then(() => null, (e) => e);
    expect(err).not.toBeNull(); // the queue is not read from behind the floor either (the independent read, N9)
    expect(calls.slice(n).filter((c) => READS.multisig(c.keys)).every((c) => c.minContextSlot === FX.slot)).toBe(true);
    expect(err.programs.every((p) => !p.read)).toBe(true);
    expect(err.programsSlot).toBeNull();
  });

  it("the programs could not be read, the vault could: the vault's own slot still holds the floor", async () => {
    // Found by the round-13b mutation run: the programs' slot hid it whenever they were read.
    let [programsDown, behind] = [true, false];
    const { fetchImpl, calls } = serveChain({
      slotOf: () => (behind ? FX.slot - 10 : FX.slot),
      fn: (impl) => async (url, init) => (programsDown && READS.programs(JSON.parse(init.body).params[0]) ? new Response("down", { status: 503 }) : impl(url, init)),
    });
    let t = NOW;
    const first = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => t }).then((q) => q, (e) => e);
    expect(first.programs.every((p) => !p.read)).toBe(true);
    expect(first.multisig).toMatchObject({ read: true, read_slot: FX.slot });
    [programsDown, behind] = [false, true]; // the programs answer again, but every node is ten slots back
    t = NOW + CACHE_MS;
    const n = calls.length;
    const err = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => t }).then(() => null, (e) => e);
    expect(err).not.toBeNull();
    expect(calls.slice(n).filter((c) => READS.multisig(c.keys)).every((c) => c.minContextSlot === FX.slot)).toBe(true);
  });

  it("a 502 carries the programs' own slot and time too", async () => {
    const { fetchImpl } = serveChain({
      fn: (impl) => async (url, init) => (READS.proposals(JSON.parse(init.body).params[0]) ? new Response("down", { status: 503 }) : impl(url, init)),
    });
    const r = respondR12();
    await handleVaultQueue({ method: "GET", headers: {}, query: {} }, r, { fetchImpl, env: ENV, nowMs: () => NOW });
    expect(r.statusCode).toBe(502);
    expect(r.body).toMatchObject({ programs_slot: FX.slot, programs_read_at: NOW });
  });
});

describe("evidence the chain read is current: the chain's own clock, read in the same call", () => {
  // CodeRabbit (2026-12-10, architecture): a cold instance has no floor, and a lagging node can
  // answer both the vault's read and the programs' read from before an upgrade key changed.
  const old = (r, { keys }) => {
    const i = keys.indexOf(CLOCK);
    if (i >= 0) r.value[i] = { ...r.value[i], data: [clockAccount(NOW - 4 * 60_000).data, "base64"] };
    return r;
  };

  it("a node whose clock is more than three minutes old is not asked again: the next one answers, and what is shown is current", async () => {
    const { fetchImpl, calls } = chain({ mangle: { url: ENV.SOLANA_RPC_URL, fn: old } });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.state).toBe("ok");
    expect(q.programs.every((p) => p.read && p.matches_registry)).toBe(true);
    const clocked = calls.filter((c) => c.keys.includes(CLOCK));
    expect(clocked.some((c) => c.url === ENV.SOLANA_RPC_URL)).toBe(true);
    expect(clocked.some((c) => c.url !== ENV.SOLANA_RPC_URL)).toBe(true);
  });

  it("every node more than three minutes old: nothing is shown green, the vault's rules and the programs are not read", async () => {
    const { fetchImpl } = chain({ clockMs: NOW - 4 * 60_000 });
    const r = respondR12();
    await handleVaultQueue({ method: "GET", headers: {}, query: {} }, r, { fetchImpl, env: ENV, nowMs: () => NOW });
    expect(r.statusCode).toBe(502);
    expect(r.body.multisig.read).toBe(false);
    expect(r.body.programs.every((p) => !p.read && !p.matches_registry)).toBe(true);
    expect(r.headers["cache-control"]).toBe("private, no-store");
  });

  it("a clock a few seconds behind, as finalized answers are, is current", async () => {
    const { fetchImpl } = chain({ clockMs: NOW - 20_000 });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.programs.every((p) => p.read && p.matches_registry)).toBe(true);
  });

  it("an answer without the clock it was asked for is a misfit: the next node is asked", async () => {
    const { fetchImpl, calls } = chain({
      mangle: { url: ENV.SOLANA_RPC_URL, fn: (r, { keys }) => (keys.includes(CLOCK) ? ((r.value[keys.indexOf(CLOCK)] = null), r) : r) },
    });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.state).toBe("ok");
    expect(calls.filter((c) => c.keys.includes(CLOCK)).some((c) => c.url !== ENV.SOLANA_RPC_URL)).toBe(true);
  });
});

describe("the 502 says only the reader's own words", () => {
  it("an upstream's own error message never reaches `detail`", async () => {
    const fetchImpl = async () => {
      throw new TypeError("fetch failed: connect ECONNREFUSED https://secret-host.test/?api-key=SECRETKEY123");
    };
    const r = respondR12();
    await handleVaultQueue({ method: "GET", headers: {}, query: {} }, r, { fetchImpl, env: ENV, nowMs: () => NOW });
    expect(r.statusCode).toBe(502);
    expect(r.body.detail).not.toMatch(/secret|ECONNREFUSED|fetch failed/i);
  });
});

describe("the route's guards: origin gate, per-address limit, breaker; and a kept answer charges neither", () => {
  const GET = { method: "GET", headers: {}, query: {} };
  beforeEach(() => {
    checkRateLimit.mockClear();
    checkGlobalLimit.mockClear();
  });

  it("a page from another site is refused before anything is charged or read (production)", async () => {
    vi.stubEnv("NODE_ENV", "production"); // the gate is open in development, as on every route
    const { fetchImpl, calls } = chain();
    const r = respondR12();
    try {
      await handleVaultQueue({ ...GET, headers: { origin: "https://elsewhere.example" } }, r, { fetchImpl, env: ENV, nowMs: () => NOW });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(r.statusCode).toBe(403);
    expect(calls).toHaveLength(0);
    expect(checkRateLimit).not.toHaveBeenCalled();
  });

  it("a cold request is charged per address (60 a minute) and to the breaker (600 a minute)", async () => {
    const { fetchImpl } = chain();
    await handleVaultQueue(GET, respondR12(), { fetchImpl, env: ENV, nowMs: () => NOW });
    expect(checkRateLimit).toHaveBeenCalledTimes(1);
    expect(checkRateLimit.mock.calls[0][0]).toBe(GET);
    expect(checkRateLimit.mock.calls[0][2]).toEqual({ limit: 60, windowSec: 60, identifier: "vault-queue" });
    expect(checkGlobalLimit).toHaveBeenCalledTimes(1);
    expect(checkGlobalLimit.mock.calls[0][1]).toEqual({ limit: 600, windowSec: 60, identifier: "vault-queue" });
  });

  it("over the per-address limit: nothing is read", async () => {
    checkRateLimit.mockResolvedValueOnce(false);
    const { fetchImpl, calls } = chain();
    await handleVaultQueue(GET, respondR12(), { fetchImpl, env: ENV, nowMs: () => NOW });
    expect(calls).toHaveLength(0);
    expect(checkGlobalLimit).not.toHaveBeenCalled();
  });

  it("the breaker open: nothing is read", async () => {
    checkGlobalLimit.mockResolvedValueOnce(false);
    const { fetchImpl, calls } = chain();
    await handleVaultQueue(GET, respondR12(), { fetchImpl, env: ENV, nowMs: () => NOW });
    expect(calls).toHaveLength(0);
  });

  it("a kept answer is given before any limit is charged: a flood that costs the chain nothing cannot spend the breaker", async () => {
    const { fetchImpl } = chain();
    await handleVaultQueue(GET, respondR12(), { fetchImpl, env: ENV, nowMs: () => NOW });
    checkRateLimit.mockClear();
    checkGlobalLimit.mockClear();
    checkGlobalLimit.mockResolvedValue(false); // the breaker open for everyone
    try {
      for (let i = 0; i < 5; i++) {
        const r = respondR12();
        await handleVaultQueue(GET, r, { fetchImpl, env: ENV, nowMs: () => NOW + 1_000 });
        expect(r.statusCode).toBe(200);
      }
    } finally {
      checkGlobalLimit.mockResolvedValue(true);
    }
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(checkGlobalLimit).not.toHaveBeenCalled();
  });

  it("two cold requests at once: the breaker is charged once, and both are answered from the one read", async () => {
    // CodeRabbit (2026-12-10): both saw no read running while the breaker was asked, and both spent it.
    const { fetchImpl } = chain();
    const [a, b] = [respondR12(), respondR12()];
    await Promise.all([handleVaultQueue(GET, a, { fetchImpl, env: ENV, nowMs: () => NOW }), handleVaultQueue(GET, b, { fetchImpl, env: ENV, nowMs: () => NOW })]);
    expect(checkRateLimit).toHaveBeenCalledTimes(2);
    expect(checkGlobalLimit).toHaveBeenCalledTimes(1);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect(b.body).toEqual(a.body);
  });

  it("a breaker refusal shared by two requests is written to each one's own reply", async () => {
    checkGlobalLimit.mockImplementationOnce(async (res) => {
      res.setHeader("Retry-After", "7");
      res.status(503).json({ error: "Service temporarily unavailable" });
      return false;
    });
    const { fetchImpl, calls } = chain();
    const [a, b] = [respondR12(), respondR12()];
    await Promise.all([handleVaultQueue(GET, a, { fetchImpl, env: ENV, nowMs: () => NOW }), handleVaultQueue(GET, b, { fetchImpl, env: ENV, nowMs: () => NOW })]);
    expect(checkGlobalLimit).toHaveBeenCalledTimes(1);
    for (const r of [a, b]) {
      expect(r.statusCode).toBe(503);
      expect(r.headers["retry-after"]).toBe("7");
      expect(r.body).toEqual({ error: "Service temporarily unavailable" });
    }
    expect(calls).toHaveLength(0);
  });

  it("a read that ends while a request is charged per address: that request is answered from it, and the breaker is not asked", async () => {
    // CodeRabbit (2026-12-10): it was asked anyway, and could answer 503 with a kept answer ready.
    const { fetchImpl } = chain();
    let firstDone;
    const done = new Promise((ok) => { firstDone = ok; });
    checkRateLimit.mockImplementationOnce(async () => true).mockImplementationOnce(async () => {
      await done; // the per-address check takes as long as the first read
      return true;
    });
    const a = respondR12();
    const b = respondR12();
    const first = handleVaultQueue(GET, a, { fetchImpl, env: ENV, nowMs: () => NOW }).then(() => firstDone());
    const second = handleVaultQueue(GET, b, { fetchImpl, env: ENV, nowMs: () => NOW });
    await Promise.all([first, second]);
    expect(checkGlobalLimit).toHaveBeenCalledTimes(1); // the first request's read only
    expect(b.statusCode).toBe(200);
    expect(b.body).toEqual(a.body);
  });

  it("a request that joins a read already running is charged per address, not to the breaker", async () => {
    let release;
    const gate = new Promise((ok) => { release = ok; });
    let started;
    const reading = new Promise((ok) => { started = ok; });
    const { fetchImpl } = chain({ onCall: async () => { started(); await gate; } });
    const a = handleVaultQueue(GET, respondR12(), { fetchImpl, env: ENV, nowMs: () => NOW });
    await reading; // the first request's read is running
    const b = handleVaultQueue(GET, respondR12(), { fetchImpl, env: ENV, nowMs: () => NOW });
    await new Promise((ok) => setTimeout(ok, 10));
    release();
    await Promise.all([a, b]);
    expect(checkRateLimit).toHaveBeenCalledTimes(2);
    expect(checkGlobalLimit).toHaveBeenCalledTimes(1);
  });

  it("a request whose per-address check ends just as the breaker admits another: at any moment, the breaker is charged once", async () => {
    // CodeRabbit (2026-12-11): the charge was let go a few steps before the read it admitted was
    // started, and a request whose own check ended in between charged the breaker again.
    for (let steps = 0; steps < 16; steps++) {
      __resetVaultQueue();
      checkRateLimit.mockClear();
      checkGlobalLimit.mockClear();
      let open;
      const gate = new Promise((ok) => { open = ok; });
      checkGlobalLimit.mockImplementationOnce(async () => {
        await gate;
        return true;
      });
      checkRateLimit.mockImplementationOnce(async () => true).mockImplementationOnce(async () => {
        await gate;
        for (let i = 0; i < steps; i++) await Promise.resolve();
        return true;
      });
      const { fetchImpl } = chain();
      const [a, b] = [respondR12(), respondR12()];
      const both = Promise.all([handleVaultQueue(GET, a, { fetchImpl, env: ENV, nowMs: () => NOW }), handleVaultQueue(GET, b, { fetchImpl, env: ENV, nowMs: () => NOW })]);
      await new Promise((ok) => setTimeout(ok, 0)); // the first is asking the breaker; the second, its own check
      open();
      await both;
      expect(checkGlobalLimit, `the second check ending ${steps} steps after the breaker's`).toHaveBeenCalledTimes(1);
      expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
      expect(b.body).toEqual(a.body);
    }
  });
});

describe("which proposals are listed, at the boundaries", () => {
  it("a draft is listed: one key can open one, and it can still be voted on", async () => {
    const { fetchImpl } = chain({ override: proposalWithStatus(39, 0) });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.queued.find((p) => p.index === 39)).toMatchObject({ status: "draft", can_still_run: true });
  });

  it("a proposal at the stale index itself is stale: it can no longer be approved", async () => {
    const { fetchImpl } = chain({ override: { ...proposalWithStatus(39, 1), [MULTISIG]: multisigWith({ stale: 39 }) } });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.queued.find((p) => p.index === 39)).toMatchObject({ status: "active", can_still_run: false });
    const { fetchImpl: one } = chain({ override: { ...proposalWithStatus(39, 1), [MULTISIG]: multisigWith({ stale: 38 }) } });
    __resetVaultQueue();
    const q2 = await readVaultQueue({ fetchImpl: one, env: ENV, nowMs: () => NOW });
    expect(q2.queued.find((p) => p.index === 39)).toMatchObject({ status: "active", can_still_run: true });
  });
});

describe("a spending limit in SOL is said in SOL", () => {
  it("500 SOL, not 500000000000 base units", () => {
    const a = describeConfigAction({ tag: 4, createKey: K(1), vaultIndex: 0, mint: "11111111111111111111111111111111", amount: 500_000_000_000n, period: 1, members: [K(2)], destinations: [] });
    expect(a.say).toContain("spend up to 500 SOL from vault 0 a day");
    expect(a.say).not.toMatch(/base units/);
  });
});

// ── The owner's call, 2026-12-10: money sent to an address this site has no name for is loud ────
// Every decoder that moves money says whom it pays, each payee with the name this site has for it;
// one that pays no one says so with an empty list. The page judges a payout from that list alone.

describe("each action says whom it pays, with the name this site has for it", () => {
  const SYSTEM = "11111111111111111111111111111111";
  const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  const [PAYEE, PAYEE_2, X] = [K(41), K(42), K(43)];
  const le32 = (n) => [...Buffer.from(Uint32Array.of(n).buffer)];
  const [P0, P1] = [VENUE_PROGRAMS[0], VENUE_PROGRAMS[1]];
  // [shape, the instruction, whom it pays]
  const cases = [
    ["an account closed by the loader", { programId: LOADER, accounts: [X, PAYEE, VAULT], data: Uint8Array.from(le32(5)) }, [PAYEE]],
    ["a program closed", { programId: LOADER, accounts: [P0.programData, PAYEE, VAULT, P0.program], data: Uint8Array.from(le32(5)) }, [PAYEE]],
    ["an upgrade, whose buffer's SOL goes to its spill account", { programId: LOADER, accounts: [P0.programData, P0.program, X, PAYEE, K(44), K(45), VAULT], data: Uint8Array.from(le32(3)) }, [PAYEE]],
    ["a SOL transfer", { programId: SYSTEM, accounts: [VAULT, PAYEE], data: Uint8Array.from([...le32(2), ...u64(1_000_000_000)]) }, [PAYEE]],
    ["a token transfer", { programId: TOKEN, accounts: [X, PAYEE, VAULT], data: Uint8Array.from([3, ...u64(5)]) }, [PAYEE]],
    ["a checked token transfer", { programId: TOKEN, accounts: [X, K(44), PAYEE, VAULT], data: Uint8Array.from([12, ...u64(5), 6]) }, [PAYEE]],
    ["a token account closed", { programId: TOKEN, accounts: [X, PAYEE, VAULT], data: Uint8Array.of(9) }, [PAYEE]],
    // cp-swap collect_protocol_fee.rs: owner, authority, pool, config, two vaults, two mints, then the two recipients.
    ["the venue's share collected from a swap pool", { programId: P0.program, accounts: [VAULT, K(44), X, K(45), K(46), K(47), K(48), K(49), PAYEE, PAYEE_2], data: Uint8Array.from([...ixDisc("collect_protocol_fee"), ...u64(1), ...u64(1)]) }, [PAYEE, PAYEE_2]],
    // range collect_protocol_fee.rs: owner, pool, config, two vaults, two mints, then the two recipients.
    ["the venue's share collected from a range pool", { programId: P1.program, accounts: [VAULT, X, K(44), K(45), K(46), K(47), K(48), PAYEE, PAYEE_2], data: Uint8Array.from([...ixDisc("collect_protocol_fee"), ...u64(1), ...u64(1)]) }, [PAYEE, PAYEE_2]],
    ["the island's share collected from a range pool", { programId: P1.program, accounts: [VAULT, X, K(44), K(45), K(46), K(47), K(48), PAYEE, PAYEE_2], data: Uint8Array.from([...ixDisc("collect_fund_fee"), ...u64(1), ...u64(1)]) }, [PAYEE, PAYEE_2]],
    // range collect_remaining_rewards.rs: reward_funder, funder_token_account (where they go back to), pool.
    ["a range pool's unearned rewards taken back", { programId: P1.program, accounts: [VAULT, PAYEE, X, K(44)], data: Uint8Array.from([...ixDisc("collect_remaining_rewards"), 0]) }, [PAYEE]],
    // bayla-ladder NotifyReward: authority, pool, mint, the funder's account, then the reward vault the amount goes to.
    ["rewards paid into a lock ladder", { programId: LADDER, accounts: [VAULT, X, K(44), K(45), PAYEE], data: Uint8Array.from([...ixDisc("notify_reward"), ...u64(5), ...u64(1)]) }, [PAYEE]],
    // cp-swap SweepFees: authority, pool, config, two vaults, two mints, then the collector's two token accounts.
    ["a swap pool's fee share swept to its collector", { programId: P0.program, accounts: [K(44), X, K(45), K(46), K(47), K(48), K(49), PAYEE, PAYEE_2], data: Uint8Array.from([...ixDisc("sweep_fees"), 1]) }, [PAYEE, PAYEE_2]],
  ];

  it.each(cases)("%s: says whom it pays, and that address is in its words", (_shape, ix, payees) => {
    const a = describeInstruction(ix);
    expect(a.decoded, a.say).toBe(true);
    expect(a.paysTo).toEqual(payees.map((address) => ({ address })));
    for (const p of payees) expect(a.say).toContain(p);
  });

  it("a payee this site has a name for is said with that name", () => {
    const fee = "2sa31zceMSTAAbSu5wfSnNA6sBYzS7r97nvZYaQouEXa";
    const a = describeInstruction({ programId: SYSTEM, accounts: [VAULT, fee], data: Uint8Array.from([...le32(2), ...u64(5)]) });
    expect(a.paysTo).toEqual([{ address: fee, label: "the vault's wrapped-SOL fee account" }]);
  });

  it("each lock ladder's reward vault is named (addresses.json), so a reward top-up stays calm", () => {
    const pool = "Bq6jovnQhayMjr5RqsezGMxgmF5851mqFAhX6LrsXTXV";
    const vault = "3yFvfhdRS9WNJEwVec7fgB3KRcKAi7Lo4jUyzzDMPAK1";
    const a = describeInstruction({ programId: LADDER, accounts: [VAULT, pool, K(44), K(45), vault], data: Uint8Array.from([...ixDisc("notify_reward"), ...u64(5), ...u64(0)]) });
    expect(a.paysTo).toEqual([{ address: vault, label: "the BAYLA lock ladder's reward vault" }]);
    for (const id of ["bobo", "soy", "brainlet", "rizz"]) {
      expect(KNOWN_ACCOUNTS[row(`ladder-reward-vault-${id}`).address]?.id).toBe(`ladder-reward-vault-${id}`);
      expect(KNOWN_ACCOUNTS[row(`ladder-pool-${id}`).address]?.id).toBe(`ladder-pool-${id}`);
    }
  });

  it("a swap pool's fee sweep without its two token accounts is raw, never a payout to no one", () => {
    // CodeRabbit (2026-12-10): it was a calm "money" action that paid no one, so an unnamed collector account stayed quiet.
    const a = describeInstruction({ programId: P0.program, accounts: [K(44), X, K(45), K(46), K(47), K(48), K(49), PAYEE], data: Uint8Array.from([...ixDisc("sweep_fees"), 0]) });
    expect(a).toMatchObject({ decoded: false, kind: "unknown", paysTo: [] });
  });

  it("rewards into a lock ladder without its reward vault are raw", () => {
    const a = describeInstruction({ programId: LADDER, accounts: [VAULT, X, K(44), K(45)], data: Uint8Array.from([...ixDisc("notify_reward"), ...u64(5), ...u64(1)]) });
    expect(a).toMatchObject({ decoded: false, kind: "unknown", paysTo: [] });
  });

  it("a range pool's fee collect without its two recipients is raw, never a payout to no one", () => {
    const a = describeInstruction({ programId: P1.program, accounts: [VAULT, X], data: Uint8Array.from([...ixDisc("collect_protocol_fee"), ...u64(1), ...u64(1)]) });
    expect(a).toMatchObject({ decoded: false, kind: "unknown", paysTo: [] });
  });

  it("an action that pays no one says so: an empty list", () => {
    const none = [
      describeInstruction({ programId: P0.program, accounts: [VAULT, "CapqvAA9HvERTwzmE26xrtFhMaNcaXXoQUADpBWqWjKy"], data: Uint8Array.from([...ixDisc("update_amm_config"), 0, ...u64(3000)]) }),
      // An amount of 0 schedules what the ladder's budget already holds: nothing is paid in.
      describeInstruction({ programId: LADDER, accounts: [VAULT, X, K(44), K(45), PAYEE], data: Uint8Array.from([...ixDisc("notify_reward"), ...u64(0), ...u64(1)]) }),
      describeInstruction({ programId: LOADER, accounts: [P0.programData, VAULT, PAYEE], data: Uint8Array.from(le32(4)) }),
      describeConfigAction({ tag: 2, newThreshold: 1 }),
      describeInstruction({ programId: "Stake11111111111111111111111111111111111111", accounts: [VAULT], data: Uint8Array.of(9) }),
    ];
    for (const a of none) expect(a.paysTo, a.say).toEqual([]);
  });

  it("the rent of finished proposals: its new collector is whom it pays", () => {
    expect(describeConfigAction({ tag: 6, newRentCollector: PAYEE }).paysTo).toEqual([{ address: PAYEE }]);
    expect(describeConfigAction({ tag: 6, newRentCollector: VAULT }).paysTo).toEqual([{ address: VAULT, label: "the team's vault" }]);
    expect(describeConfigAction({ tag: 6, newRentCollector: null }).paysTo).toEqual([]);
  });

  it("a spending limit lets its members move money without a vote or the wait: a change to the vault's rules", () => {
    const a = describeConfigAction({ tag: 4, createKey: K(1), vaultIndex: 0, mint: SYSTEM, amount: 1_000_000_000n, period: 1, members: [PAYEE], destinations: [] });
    expect(a.kind).toBe("keys");
  });

  it("a spending limit removed is a change to the vault's rules too, and pays no one", () => {
    // CodeRabbit (2026-12-10): it was "money", so a limit's removal sat calm in the count.
    const a = describeConfigAction({ tag: 5, spendingLimit: K(1) });
    expect(a).toMatchObject({ kind: "keys", paysTo: [] });
  });

  it("the live queue: #18 pays the team's deploy key and #39 the vault's own fee account, both by name", async () => {
    __resetVaultQueue();
    const answer = JSON.parse(JSON.stringify(await readVaultQueue({ fetchImpl: serveChain().fetchImpl, env: ENV, nowMs: () => NOW })));
    const pays = Object.fromEntries(answer.queued.map((p) => [p.index, p.actions.flatMap((a) => a.paysTo)]));
    expect(pays[18]).toEqual([{ address: "CqcVvaMvesrSKrUSbqBqr9mLjKLJuYqhaXg1gXpR41cg", label: "the team's deploy key" }]);
    expect(pays[37]).toEqual([{ address: VAULT, label: "the team's vault" }]);
    expect(pays[39]).toEqual([{ address: "2sa31zceMSTAAbSu5wfSnNA6sBYzS7r97nvZYaQouEXa", label: "the vault's wrapped-SOL fee account" }]);
  });
});

// ── The independent read of 36b0264a6 + 992a0dcdc (2026-12-10): each rule below failed before ──

describe("the reward funds have their names before #1465 pays from them (N12)", () => {
  it.each([
    ["DJzJnSdybNQEBmrKJC17zJ4RJ7rHbXoznyrxwrhwDHqk", "the stakers' reward fund"],
    ["9bxWHLtNnfXDU6c6yeGfrgrBwh2jWxFe8tpLpVUqBsMk", "the LPs' reward fund"],
  ])("SOL sent to %s is a payout to %s: named, so never loud", (fund, label) => {
    const a = describeInstruction({ programId: "11111111111111111111111111111111", accounts: [VAULT, fund], data: Uint8Array.from([2, 0, 0, 0, ...u64(1_000_000_000)]) });
    expect(a.paysTo).toEqual([{ address: fund, label }]);
    expect(a.say).toContain(fund);
  });
});

describe("amounts in their own coin where the coin is known (N13)", () => {
  const BAYLA = "7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump";
  const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const BAYLA_POOL = "Bq6jovnQhayMjr5RqsezGMxgmF5851mqFAhX6LrsXTXV";
  const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  it("rewards into the BAYLA lock ladder are said in BAYLA", () => {
    const a = describeInstruction({ programId: LADDER, accounts: [VAULT, BAYLA_POOL, BAYLA, K(45), K(46)], data: Uint8Array.from([...ixDisc("notify_reward"), ...u64(50_000_000_000), ...u64(1_500_000)]) });
    expect(a.say).toMatch(/^Pay 50,000 BAYLA of rewards into lock ladder /);
    expect(a.say).toContain("(1.5 BAYLA from its budget)");
    expect(a.say).not.toContain("base units");
  });
  it("a coin this site does not know stays in the chain's base units, with its whole address", () => {
    const a = describeInstruction({ programId: LADDER, accounts: [VAULT, K(44), K(47), K(45), K(46)], data: Uint8Array.from([...ixDisc("notify_reward"), ...u64(5), ...u64(1)]) });
    expect(a.say).toContain(`Pay 5 base units of token ${K(47)} of rewards`);
  });
  it("a send from the vault's USDC fee account is said in USDC, with the coin's whole address", () => {
    const a = describeInstruction({ programId: TOKEN, accounts: ["3gGzyz6cushQWNTAYRj4qJoQJyGcqdctXh98vNwBRvZ6", K(44), VAULT], data: Uint8Array.from([3, ...u64(25_000_000_000)]) });
    expect(a.say).toMatch(new RegExp(`^Send 25,000 USDC \\(token ${USDC}\\) from token account `));
  });
  it("a send from a token account this site does not know stays in base units", () => {
    const a = describeInstruction({ programId: TOKEN, accounts: [K(43), K(44), VAULT], data: Uint8Array.from([3, ...u64(25_000_000_000)]) });
    expect(a.say).toMatch(/^Send 25,000,000,000 base units from token account /);
  });
  it("a USDC spending limit is said in USDC", () => {
    const a = describeConfigAction({ tag: 4, createKey: K(1), vaultIndex: 0, mint: USDC, amount: 25_000_000_000n, period: 1, members: [K(2)], destinations: [] });
    expect(a.say).toContain(`spend up to 25,000 USDC (token ${USDC})`);
  });
});

describe("a program's problems are sentences (N13)", () => {
  it("each starts with a capital and ends with a full stop", async () => {
    const pd = FX.programs[VENUE_PROGRAMS[0].program].programData;
    const { fetchImpl } = chain({ override: { [pd.address]: { ...pd, data: Buffer.from(pd.data, "base64").subarray(0, 2).toString("base64") } } });
    const q = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.programs[0].problems).toEqual(["The code account could not be read."]);
  });
});

describe("the chain's clock vouches only for its own slot, and only from now (N10)", () => {
  it("a clock more than three minutes ahead is a misfit: the next node answers", async () => {
    const { fetchImpl, calls } = chain({ clockMs: NOW + MAX_CHAIN_LAG_MS + 60_000 });
    const err = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW }).then(() => null, (e) => e);
    expect(err).not.toBeNull();
    expect(calls.some((c) => c.url !== ENV.SOLANA_RPC_URL)).toBe(true);
  });
  it("an answer that says a slot far ahead of its own clock never raises the floor: the next refresh reads every program", async () => {
    let glitch = true;
    const { fetchImpl } = chain({
      mangle: { url: ENV.SOLANA_RPC_URL, fn: (r) => (glitch ? { ...r, context: { slot: r.context.slot + 100_000 } } : r) },
    });
    let t = NOW;
    const first = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => t });
    expect(first.programs_slot).toBe(FX.slot); // the glitching node's answer was not used
    glitch = false;
    t = NOW + CACHE_MS;
    const second = await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => t });
    expect(second.programs.every((p) => p.read)).toBe(true);
    expect(second.programs_slot).toBe(FX.slot);
  });
});

describe("a refused refresh gives the last whole answer, dated as read (N8)", () => {
  it("within KEEP_LAST_MS: 200, its own read time, never kept at the edge; past it: 502", async () => {
    const { fetchImpl } = chain();
    let t = NOW;
    let budget = true;
    const ask = async () => {
      const r = respondR12();
      await handleVaultQueue({ method: "GET", headers: {}, query: {} }, r, { fetchImpl, env: ENV, nowMs: () => t, mayRefresh: async () => budget });
      return r;
    };
    const a = await ask();
    expect(a.statusCode).toBe(200);
    budget = false;
    t = NOW + CACHE_MS + 1_000;
    const b = await ask();
    expect(b.statusCode).toBe(200);
    expect(b.body.read_at).toBe(a.body.read_at);
    expect(b.headers["cache-control"]).toBe("private, no-store");
    t = NOW + KEEP_LAST_MS + 1_000;
    const c = await ask();
    expect(c.statusCode).toBe(502);
  });
});

// The fourth independent read and CodeRabbit (2026-12-11): once this instance has seen something at a
// slot, nothing older is given over it.
describe("nothing older is given over something newer this instance saw", () => {
  const GET = { method: "GET", headers: {}, query: {} };
  let t;
  let budget;
  let served;
  const ask = async () => {
    const r = respondR12();
    await handleVaultQueue(GET, r, { fetchImpl: served.fetchImpl, env: ENV, nowMs: () => t, mayRefresh: async () => budget });
    return r;
  };
  beforeEach(() => {
    t = NOW;
    budget = true;
    served = chain();
  });
  const failing = (key) => ({ keys }) => {
    if (keys.includes(key)) throw new TypeError("fetch failed");
  };

  it("a failed read that saw the wait cut puts the older whole answer out of use: a refused refresh says not read, never the 48 hours", async () => {
    expect((await ask()).statusCode).toBe(200);
    served = chain({ override: { [FX.multisig.address]: multisigWith({ timeLock: 3600 }) }, onCall: failing(proposalAddress(39)) });
    t = NOW + CACHE_MS + 1_000;
    const cut = await ask();
    expect(cut.statusCode).toBe(502);
    expect(cut.body.multisig.time_lock_secs).toBe(3600);
    budget = false;
    t += RETRY_AFTER_MS + 1_000;
    const after = await ask();
    expect(after.statusCode).toBe(502);
    expect(after.body.multisig.time_lock_secs ?? null).not.toBe(172_800);
  });

  it("a failed read that saw a program's upgrade key moved puts the older whole answer out of use too", async () => {
    expect((await ask()).statusCode).toBe(200);
    const cp = FX.programs["EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT"].programData;
    const b = Buffer.from(cp.data, "base64");
    b.set(base58.decode(DEPLOYER), 13);
    served = chain({ override: { [cp.address]: { ...cp, data: b.toString("base64") } }, onCall: failing(proposalAddress(39)) });
    t = NOW + CACHE_MS + 1_000;
    const moved = await ask();
    expect(moved.statusCode).toBe(502);
    expect(moved.body.programs[0].matches_registry).toBe(false);
    budget = false;
    t += RETRY_AFTER_MS + 1_000;
    expect((await ask()).statusCode).toBe(502);
  });

  // The fifth independent read (2026-12-11): a failure that saw a new proposal kept the calm answer
  // from before it, and gave it again on a refusal.
  it("a failed read that saw the queue move on (a proposal added) puts the older whole answer out of use", async () => {
    expect((await ask()).statusCode).toBe(200);
    const b = Buffer.from(FX.multisig.data, "base64");
    b.writeBigUInt64LE(40n, 78);
    served = chain({ override: { [FX.multisig.address]: { ...FX.multisig, data: b.toString("base64") } }, onCall: failing(proposalAddress(40)) });
    t = NOW + CACHE_MS + 1_000;
    const moved = await ask();
    expect(moved.statusCode).toBe(502);
    expect(moved.body.multisig.transaction_index).toBe(40);
    budget = false;
    t += RETRY_AFTER_MS + 1_000;
    expect((await ask()).statusCode).toBe(502);
  });

  it("a failed read that saw the queue as it was keeps the older whole answer for a refusal", async () => {
    expect((await ask()).statusCode).toBe(200);
    served = chain({ onCall: failing(proposalAddress(39)) });
    t = NOW + CACHE_MS + 1_000;
    expect((await ask()).statusCode).toBe(502);
    budget = false;
    t += RETRY_AFTER_MS + 1_000;
    const again = await ask();
    expect(again.statusCode).toBe(200);
    expect(again.body.read_at).toBe(NOW);
  });

  it("a newer answer that was not whole puts the older whole answer out of use", async () => {
    expect((await ask()).statusCode).toBe(200);
    served = chain({ onCall: failing(VENUE_PROGRAMS[0].program) });
    t = NOW + CACHE_MS + 1_000;
    const half = await ask();
    expect(half.statusCode).toBe(200);
    expect(half.body.programs.every((p) => !p.read)).toBe(true);
    budget = false;
    t += RETRY_AFTER_MS + 1_000;
    expect((await ask()).statusCode).toBe(502);
  });

  it("the last whole answer given on a refusal is kept no longer than its own KEEP_LAST_MS", async () => {
    expect((await ask()).statusCode).toBe(200);
    budget = false;
    t = NOW + KEEP_LAST_MS - 2_000;
    expect((await ask()).statusCode).toBe(200);
    t = NOW + KEEP_LAST_MS + 1_000;
    expect((await ask()).statusCode).toBe(502);
  });

  it("a proposal account that does not read as one: its row is shown, but the answer is read again soon and never kept at the edge", async () => {
    const p = FX.proposals[39];
    served = chain({ override: { [p.address]: { ...p, data: Buffer.alloc(120, 7).toString("base64") } } });
    const first = await ask();
    expect(first.statusCode).toBe(200);
    expect(first.body.queued.find((x) => x.index === 39).status).toBe("unreadable");
    expect(first.headers["cache-control"]).toBe("private, no-store");
    const before = served.calls.length;
    t = NOW + RETRY_AFTER_MS + 1_000;
    await ask();
    expect(served.calls.length).toBeGreaterThan(before);
  });

  it("the read that ends the check raises the floor too: the next refresh asks from the slot it was answered at", async () => {
    let multisigReads = 0;
    served = chain({ slotOf: ({ keys }) => (keys[0] === FX.multisig.address && multisigReads++ > 0 ? FX.slot + 100 : FX.slot) });
    expect((await ask()).statusCode).toBe(200);
    served = chain();
    t = NOW + CACHE_MS + 1_000;
    await ask();
    expect(served.calls[0].minContextSlot).toBe(FX.slot + 100);
  });

  it("one deadline from the request's arrival: limits that take their time leave the read only what is left, and it says so", async () => {
    checkRateLimit.mockImplementationOnce(async () => {
      t += 11_600;
      return true;
    });
    const r = await ask();
    expect(r.statusCode).toBe(502);
    expect(r.body.detail).toMatch(/ran out of time/);
  });
});

// ── Round 13c: token accounts the named vaults own are named, by owner (the independent read, 2026-12-11) ──

describe("money to a token account one of the named vaults owns is money to that vault, by owner", () => {
  const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
  const ATA = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
  const SYSTEM = "11111111111111111111111111111111";
  const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const BAYLA = "7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump";
  const fund = (id) => Object.keys(KNOWN_ACCOUNTS).find((a) => KNOWN_ACCOUNTS[a].id === id);
  const STAKERS = fund("squads-vault-stakers-fund");
  const LPS = fund("squads-vault-lps-fund");
  // Each derived with the token-account program, checked 2026-12-11: the LPs' fund's USDC account
  // (classic token program), and the team's vault's and the stakers' fund's BAYLA accounts (Token-2022).
  const LPS_USDC = "8P4dE7sTioDszQgKaP49RQbvo4vZTEZ8BZtf5udPStS7";
  const TREASURY_BAYLA = "4HUXwHSie4q52eZiazheRqTHCABQZXJ4Yx3GkdBAwavy";
  const STAKERS_BAYLA = "34Yz4Jt191HwVwvG3Nw9NtnadnhDizXRXKrDV69LehiM";
  const VAULT_USDC = "3gGzyz6cushQWNTAYRj4qJoQJyGcqdctXh98vNwBRvZ6";
  const VAULT_WSOL = "2sa31zceMSTAAbSu5wfSnNA6sBYzS7r97nvZYaQouEXa";

  /** The fixture's transaction #39 (or #18, both approved), holding these instructions instead, from vault `vaultIndex`. */
  function holding(ixs, vaultIndex = 0, index = 39) {
    const tx = FX.transactions[index];
    const b = Buffer.from(tx.data, "base64");
    let o = 8 + 32 + 32 + 8 + 1; // discriminator, multisig, creator, index, bump
    b[o] = vaultIndex;
    o += 2; // vault index, vault bump
    o += 4 + b.readUInt32LE(o); // ephemeral signer bumps
    const keys = [...new Set(ixs.flatMap((ix) => [...ix.accounts, ix.program]))];
    const u32 = (n) => {
      const x = Buffer.alloc(4);
      x.writeUInt32LE(n);
      return x;
    };
    const message = Buffer.concat([
      Buffer.from([1, 1, keys.length - 1]),
      u32(keys.length),
      ...keys.map((k) => Buffer.from(base58.decode(k))),
      u32(ixs.length),
      ...ixs.map((ix) => Buffer.concat([Buffer.from([keys.indexOf(ix.program)]), u32(ix.accounts.length), Buffer.from(ix.accounts.map((a) => keys.indexOf(a))), u32(ix.data.length), Buffer.from(ix.data)])),
      u32(0),
    ]);
    return { [tx.address]: { ...tx, data: Buffer.concat([b.subarray(0, o), message]).toString("base64") } };
  }
  /**
   * A token account on chain: coin, owner, who may close it, who may spend from it (and how much), and
   * whether it is wrapped SOL. Token-2022 ones carry their type (2) at 165 and their extensions, by
   * default the one the token-account program gives every account it opens (an owner that cannot change, 7).
   */
  function tokenAccount(mint, owner, { program = TOKEN, state = 1, closer = null, delegate = null, delegated = 0n, native = null, extensions = [[7, 0]], size } = {}) {
    const exts = program === TOKEN_2022 ? extensions : [];
    size ??= exts.length ? 166 + exts.reduce((n, [, len]) => n + 4 + len, 0) : 165;
    const b = Buffer.alloc(size);
    Buffer.from(base58.decode(mint)).copy(b, 0);
    Buffer.from(base58.decode(owner)).copy(b, 32);
    if (delegate) {
      b.writeUInt32LE(1, 72);
      Buffer.from(base58.decode(delegate)).copy(b, 76);
      b.writeBigUInt64LE(BigInt(delegated), 121);
    }
    b[108] = state;
    if (native !== null) {
      b.writeUInt32LE(1, 109);
      b.writeBigUInt64LE(BigInt(native), 113);
    }
    if (closer) {
      b.writeUInt32LE(1, 129);
      Buffer.from(base58.decode(closer)).copy(b, 133);
    }
    if (size > 165) {
      b[165] = 2;
      let i = 166;
      for (const [type, len] of exts) {
        if (i + 4 > size) break;
        b.writeUInt16LE(type, i);
        b.writeUInt16LE(len, i + 2);
        i += 4 + len;
      }
    }
    return { owner: program, executable: false, lamports: 2_039_280, space: size, data: b.toString("base64") };
  }
  const openFor = (account, wallet, mint, program = TOKEN) => ({ program: ATA, accounts: [VAULT, account, wallet, mint, SYSTEM, program], data: [1] });
  const sendChecked = (from, mint, to, authority, amount, decimals, program = TOKEN) => ({ program, accounts: [from, mint, to, authority], data: [12, ...u64(amount), decimals] });
  const send = (from, to, authority, amount, program = TOKEN) => ({ program, accounts: [from, to, authority], data: [3, ...u64(amount)] });
  // Each read from a cold reader: a test that reads more than once would get its first answer again.
  const actionsOf = async (override) => {
    __resetVaultQueue();
    const served = chain({ override });
    const q = await readVaultQueue({ fetchImpl: served.fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.state).toBe("ok");
    return { actions: q.queued.find((p) => p.index === 39).actions, calls: served.calls };
  };
  beforeEach(() => __resetVaultQueue());

  it("USDC to the LPs' fund, into the account the same transaction opens for it: read, not there yet, named by that opening", async () => {
    const { actions, calls } = await actionsOf(holding([openFor(LPS_USDC, LPS, USDC), sendChecked(VAULT_USDC, USDC, LPS_USDC, VAULT, 25_000_000_000, 6)]));
    const sent = actions.find((a) => a.name === "transfer_checked");
    expect(sent.paysTo).toEqual([{ address: LPS_USDC, label: "the LPs' reward fund's USDC account" }]);
    expect(sent.say).toBe(`Send 25,000 USDC (token ${USDC}) from token account ${VAULT_USDC} (the vault's USDC fee account) to ${LPS_USDC} (the LPs' reward fund's USDC account).`);
    expect(calls.filter((c) => c.keys.includes(LPS_USDC))).toHaveLength(1);
  });

  // The fourth independent read and CodeRabbit (2026-12-11): an opening was believed for any address,
  // in any proposal, so a send of the vault's money to a stranger read calm.
  it("an opening in another proposal names nothing here: 25,000 USDC to a stranger's account stays unnamed", async () => {
    const stranger = K(80);
    const { actions } = await actionsOf({
      ...holding([openFor(stranger, LPS, USDC)], 0, 18),
      ...holding([sendChecked(VAULT_USDC, USDC, stranger, VAULT, 25_000_000_000, 6)]),
      [stranger]: tokenAccount(USDC, K(81)),
    });
    expect(actions[0].paysTo).toEqual([{ address: stranger }]);
  });

  it("an opening in another proposal, even of the fund's own derived address, names nothing here: it may never run", async () => {
    const { actions } = await actionsOf({ ...holding([openFor(LPS_USDC, LPS, USDC)], 0, 18), ...holding([sendChecked(VAULT_USDC, USDC, LPS_USDC, VAULT, 1_000_000, 6)]) });
    expect(actions[0].paysTo).toEqual([{ address: LPS_USDC }]);
  });

  it("a fee sweep's payee opened by a separate proposal stays unnamed", async () => {
    const sweep = { program: VENUE_PROGRAMS[0].program, accounts: [VAULT, K(61), K(62), K(63), K(64), K(65), K(66), VAULT_WSOL, TREASURY_BAYLA], data: [...ixDisc("sweep_fees"), 0] };
    const { actions } = await actionsOf({ ...holding([openFor(TREASURY_BAYLA, VAULT, BAYLA, TOKEN_2022)], 0, 18), ...holding([sweep]) });
    expect(actions[0].paysTo).toEqual([{ address: VAULT_WSOL, label: "the vault's wrapped-SOL fee account" }, { address: TREASURY_BAYLA }]);
  });

  it("an opening in the same transaction that claims an address the program would not open for that vault names nothing", async () => {
    const { actions } = await actionsOf(holding([openFor(K(82), LPS, USDC), sendChecked(VAULT_USDC, USDC, K(82), VAULT, 1_000_000, 6)]));
    expect(actions.find((a) => a.name === "transfer_checked").paysTo).toEqual([{ address: K(82) }]);
  });

  it("an opening of an account already on chain names nothing: the chain's owner does", async () => {
    const { actions } = await actionsOf({ ...holding([openFor(LPS_USDC, LPS, USDC), sendChecked(VAULT_USDC, USDC, LPS_USDC, VAULT, 1_000_000, 6)]), [LPS_USDC]: tokenAccount(USDC, K(83)) });
    expect(actions.find((a) => a.name === "transfer_checked").paysTo).toEqual([{ address: LPS_USDC }]);
  });

  it("1,000 SOL to a fund-owned token account a stranger may close stays unnamed: closing it pays the stranger", async () => {
    const solTo = (to, lamports) => ({ program: SYSTEM, accounts: [VAULT, to], data: [2, 0, 0, 0, ...u64(lamports)] });
    const { actions } = await actionsOf({ ...holding([solTo(K(84), 1_000_000_000_000)]), [K(84)]: tokenAccount(USDC, LPS, { closer: K(85) }) });
    expect(actions[0].paysTo).toEqual([{ address: K(84) }]);
  });

  it("a fund-owned token account only a named vault may close is named", async () => {
    const { actions } = await actionsOf({ ...holding([send(VAULT_USDC, K(86), VAULT, 1)]), [K(86)]: tokenAccount(USDC, LPS, { closer: VAULT }) });
    expect(actions[0].paysTo).toEqual([{ address: K(86), label: "the LPs' reward fund's USDC account" }]);
  });

  // The fifth independent read (2026-12-11): a delegate spends from an account without its owner, so
  // money sent to a fund's account a stranger is the delegate of is the stranger's to take.
  describe("named only when nothing in the account lets anyone but its owner move what is sent there", () => {
    const STRANGER = K(90);
    const WSOL = "So11111111111111111111111111111111111111112";
    // The LPs' fund's wrapped-SOL account, derived with the token-account program (2026-12-11).
    const LPS_WSOL = "DrNiDamKs68DsCbwEj4VWzKsQzLXKw7pYdz4xzjRZr7a";
    const MAX = 18446744073709551615n;
    const solTo = (to, lamports) => ({ program: SYSTEM, accounts: [VAULT, to], data: [2, 0, 0, 0, ...u64(lamports)] });

    it("25,000 USDC to a USDC account the LPs' fund owns, a stranger its delegate: unnamed", async () => {
      const { actions } = await actionsOf({ ...holding([sendChecked(VAULT_USDC, USDC, K(91), VAULT, 25_000_000_000, 6)]), [K(91)]: tokenAccount(USDC, LPS, { delegate: STRANGER, delegated: MAX }) });
      expect(actions[0].paysTo).toEqual([{ address: K(91) }]);
    });

    it("the same into the fund's own derived USDC account, a stranger its delegate: unnamed", async () => {
      const { actions } = await actionsOf({ ...holding([sendChecked(VAULT_USDC, USDC, LPS_USDC, VAULT, 25_000_000_000, 6)]), [LPS_USDC]: tokenAccount(USDC, LPS, { delegate: STRANGER, delegated: MAX }) });
      expect(actions[0].paysTo).toEqual([{ address: LPS_USDC }]);
    });

    it("1,000 SOL to the fund's wrapped-SOL account, a stranger its delegate: unnamed (the delegate's send moves the SOL itself)", async () => {
      const { actions } = await actionsOf({ ...holding([solTo(LPS_WSOL, 1_000_000_000_000)]), [LPS_WSOL]: tokenAccount(WSOL, LPS, { delegate: STRANGER, delegated: MAX, native: 2_039_280 }) });
      expect(actions[0].paysTo).toEqual([{ address: LPS_WSOL }]);
    });

    it("a delegate allowed nothing is still a delegate, and a vault's own delegate too: unnamed, the safe side", async () => {
      for (const delegate of [STRANGER, VAULT]) {
        const { actions } = await actionsOf({ ...holding([send(VAULT_USDC, K(92), VAULT, 1)]), [K(92)]: tokenAccount(USDC, LPS, { delegate, delegated: 0n }) });
        expect(actions[0].paysTo).toEqual([{ address: K(92) }]);
      }
    });

    it("a plain wrapped-SOL account of the fund, and a plain USDC one, are named", async () => {
      const { actions } = await actionsOf({
        ...holding([solTo(LPS_WSOL, 1_000_000_000_000), send(VAULT_USDC, LPS_USDC, VAULT, 1)]),
        [LPS_WSOL]: tokenAccount(WSOL, LPS, { native: 2_039_280 }),
        [LPS_USDC]: tokenAccount(USDC, LPS),
      });
      expect(actions[0].paysTo).toEqual([{ address: LPS_WSOL, label: "the LPs' reward fund's wrapped SOL account" }]);
      expect(actions[1].paysTo).toEqual([{ address: LPS_USDC, label: "the LPs' reward fund's USDC account" }]);
    });

    it("a frozen account, or one whose wrapped-SOL mark is not a valid one, is not named", async () => {
      const frozen = tokenAccount(USDC, LPS, { state: 2 });
      const odd = tokenAccount(USDC, LPS);
      const b = Buffer.from(odd.data, "base64");
      b.writeUInt32LE(2, 109);
      for (const body of [frozen, { ...odd, data: b.toString("base64") }]) {
        const { actions } = await actionsOf({ ...holding([send(VAULT_USDC, K(93), VAULT, 1)]), [K(93)]: body });
        expect(actions[0].paysTo).toEqual([{ address: K(93) }]);
      }
    });

    it("Token-2022: plain extensions are named; confidential balances, one the page does not know, or one past the end are not", async () => {
      const at = (extensions, size) => ({ ...holding([send(VAULT_USDC, TREASURY_BAYLA, STAKERS, 1, TOKEN_2022)], 1), [TREASURY_BAYLA]: tokenAccount(BAYLA, VAULT, { program: TOKEN_2022, extensions, size }) });
      const label = "the team's vault's BAYLA account";
      expect((await actionsOf(at([[7, 0], [2, 8], [8, 1], [11, 1], [13, 0], [15, 1], [27, 1]]))).actions[0].paysTo).toEqual([{ address: TREASURY_BAYLA, label }]);
      for (const [extensions, size] of [[[[7, 0], [5, 295]]], [[[99, 0]]], [[[7, 0], [2, 40]], 180]]) {
        expect((await actionsOf(at(extensions, size))).actions[0].paysTo).toEqual([{ address: TREASURY_BAYLA }]);
      }
    });

    it("1 lamport sent first to the fund's derived address: its own opening in the same transaction still names it (an empty System account is not opened yet)", async () => {
      const { actions } = await actionsOf({
        ...holding([openFor(LPS_USDC, LPS, USDC), sendChecked(VAULT_USDC, USDC, LPS_USDC, VAULT, 500_000_000, 6)]),
        [LPS_USDC]: { owner: SYSTEM, executable: false, lamports: 1, space: 0, data: "" },
      });
      expect(actions.find((a) => a.name === "transfer_checked").paysTo).toEqual([{ address: LPS_USDC, label: "the LPs' reward fund's USDC account" }]);
    });

    it("an address holding data under the System program is not \"not opened yet\": the opening does not name it", async () => {
      const { actions } = await actionsOf({
        ...holding([openFor(LPS_USDC, LPS, USDC), sendChecked(VAULT_USDC, USDC, LPS_USDC, VAULT, 500_000_000, 6)]),
        [LPS_USDC]: { owner: SYSTEM, executable: false, lamports: 1_000_000, space: 8, data: Buffer.alloc(8).toString("base64") },
      });
      expect(actions.find((a) => a.name === "transfer_checked").paysTo).toEqual([{ address: LPS_USDC }]);
    });
  });

  it("the payees' read failing leaves them unnamed, and the queue is still said", async () => {
    const served = chain({
      override: holding([send(VAULT_USDC, K(87), VAULT, 1)]),
      onCall: ({ keys }) => {
        if (keys.includes(K(87))) throw new TypeError("fetch failed");
      },
    });
    const q = await readVaultQueue({ fetchImpl: served.fetchImpl, env: ENV, nowMs: () => NOW });
    expect(q.state).toBe("ok");
    expect(q.queued.find((p) => p.index === 39).actions[0].paysTo).toEqual([{ address: K(87) }]);
    expect(served.calls.filter((c) => c.keys.includes(K(87))).length).toBeLessThanOrEqual(3);
  });

  it("the payees' read leaves the check that ends the read its time: every upstream slow for the payees, the queue is still said", async () => {
    let t = NOW;
    const env = { SOLANA_RPC_URL: "https://rpc.test", SOLANA_RPC_URL_FALLBACK: "https://fallback.test" };
    const served = chain({
      override: holding([send(VAULT_USDC, K(88), VAULT, 1)]),
      onCall: ({ keys }) => {
        if (!keys.includes(K(88))) return;
        t += 4_000; // each upstream takes 4 seconds to fail
        throw new TypeError("fetch failed");
      },
    });
    const q = await readVaultQueue({ fetchImpl: served.fetchImpl, env, nowMs: () => t });
    expect(q.state).toBe("ok");
    expect(q.queued.find((p) => p.index === 39).actions[0].paysTo).toEqual([{ address: K(88) }]);
    expect(served.calls.filter((c) => c.keys.includes(K(88)))).toHaveLength(2); // the third would end past the deadline
  });

  // CodeRabbit (2026-12-11): the payees' read took tries out of the same budget as the check that ends
  // the read. A vault of 1,000 transactions read through two failing upstreams spends 29 of the 30
  // tries before the payees: the last is the closing check's.
  it("with one try left, the payees are not read: the closing check takes it, the queue is said, the payee unnamed", async () => {
    __resetVaultQueue();
    const env = { SOLANA_RPC_URL: "https://rpc.test", SOLANA_RPC_URL_FALLBACK: "https://fallback.test" };
    const ms = Buffer.from(FX.multisig.data, "base64");
    ms.writeBigUInt64LE(1000n, 78);
    const props = new Set(Array.from({ length: 1000 }, (_, k) => proposalAddress(k + 1)));
    let fallbackFailed = 0;
    const served = chain({
      override: {
        ...holding([send(VAULT_USDC, K(94), VAULT, 1)]),
        [K(94)]: tokenAccount(USDC, LPS),
        [FX.multisig.address]: { ...FX.multisig, data: ms.toString("base64") },
      },
      onCall: ({ url, keys }) => {
        if (!keys.some((k) => props.has(k))) return;
        if (url === env.SOLANA_RPC_URL || (url === env.SOLANA_RPC_URL_FALLBACK && fallbackFailed++ < 5)) throw new TypeError("fetch failed");
      },
    });
    const q = await readVaultQueue({ fetchImpl: served.fetchImpl, env, nowMs: () => NOW });
    expect(q.state).toBe("ok");
    expect(q.multisig.checked_at_end).toBe(true);
    expect(q.queued.find((p) => p.index === 39).actions[0].paysTo).toEqual([{ address: K(94) }]);
    expect(served.calls.filter((c) => c.keys.includes(K(94)))).toHaveLength(0);
    expect(served.calls).toHaveLength(MAX_TRIES);
  });

  it("USDC to the LPs' fund's account already on chain: read, and named by its owner", async () => {
    const { actions, calls } = await actionsOf({ ...holding([sendChecked(VAULT_USDC, USDC, LPS_USDC, VAULT, 25_000_000_000, 6)]), [LPS_USDC]: tokenAccount(USDC, LPS) });
    expect(actions[0].paysTo).toEqual([{ address: LPS_USDC, label: "the LPs' reward fund's USDC account" }]);
    expect(calls.filter((c) => c.keys.includes(LPS_USDC))).toHaveLength(1);
  });

  it("BAYLA from the stakers' fund to the team's vault's BAYLA account (Token-2022, as #1465 pays monthly): named by its owner", async () => {
    const { actions } = await actionsOf({
      ...holding([sendChecked(STAKERS_BAYLA, BAYLA, TREASURY_BAYLA, STAKERS, 2_000_000_000_000, 6, TOKEN_2022)], 1),
      [TREASURY_BAYLA]: tokenAccount(BAYLA, VAULT, { program: TOKEN_2022 }),
    });
    expect(actions[0].paysTo).toEqual([{ address: TREASURY_BAYLA, label: "the team's vault's BAYLA account" }]);
    expect(actions[0].say).toContain(`to ${TREASURY_BAYLA} (the team's vault's BAYLA account).`);
  });

  it("a SOL/BAYLA fee sweep into the vault's wrapped-SOL and BAYLA accounts: both named", async () => {
    const sweep = { program: VENUE_PROGRAMS[0].program, accounts: [VAULT, K(61), K(62), K(63), K(64), K(65), K(66), VAULT_WSOL, TREASURY_BAYLA], data: [...ixDisc("sweep_fees"), 0] };
    const { actions } = await actionsOf({ ...holding([sweep]), [TREASURY_BAYLA]: tokenAccount(BAYLA, VAULT, { program: TOKEN_2022 }) });
    expect(actions[0].name).toBe("sweep_fees");
    expect(actions[0].paysTo).toEqual([
      { address: VAULT_WSOL, label: "the vault's wrapped-SOL fee account" },
      { address: TREASURY_BAYLA, label: "the team's vault's BAYLA account" },
    ]);
  });

  it("a plain send to a token account another wallet owns stays unnamed", async () => {
    const { actions } = await actionsOf({ ...holding([send(VAULT_USDC, K(70), VAULT, 5_000_000)]), [K(70)]: tokenAccount(USDC, K(71)) });
    expect(actions[0].paysTo).toEqual([{ address: K(70) }]);
    expect(actions[0].say).toBe(`Send 5 USDC (token ${USDC}) from token account ${VAULT_USDC} (the vault's USDC fee account) to ${K(70)}.`);
  });

  it("an account opened in the same proposal for another wallet stays unnamed", async () => {
    const { actions } = await actionsOf(holding([openFor(K(72), K(73), USDC), sendChecked(VAULT_USDC, USDC, K(72), VAULT, 1_000_000, 6)]));
    expect(actions.find((a) => a.name === "transfer_checked").paysTo).toEqual([{ address: K(72) }]);
  });

  it("only a token account is named by its owner: not an uninitialised one, a Token-2022 multisig, a mint-sized body, or another program's", async () => {
    const shapes = [
      tokenAccount(USDC, LPS, { state: 0 }),
      tokenAccount(USDC, LPS, { program: TOKEN_2022, size: 355 }),
      tokenAccount(USDC, LPS, { size: 82 }),
      { ...tokenAccount(USDC, LPS), owner: SYSTEM },
    ];
    for (const shape of shapes) {
      __resetVaultQueue();
      const { actions } = await actionsOf({ ...holding([send(VAULT_USDC, K(74), VAULT, 1)]), [K(74)]: shape });
      expect(actions[0].paysTo).toEqual([{ address: K(74) }]);
    }
  });

  it("a send says its amount one way, checked or not", async () => {
    const { actions } = await actionsOf(holding([send(VAULT_USDC, K(75), VAULT, 12_500_000_000), sendChecked(VAULT_USDC, USDC, K(75), VAULT, 12_500_000_000, 6)]));
    const [plain, checked] = actions;
    expect(plain.say).toBe(`Send 12,500 USDC (token ${USDC}) from token account ${VAULT_USDC} (the vault's USDC fee account) to ${K(75)}.`);
    expect(checked.say).toBe(plain.say);
  });
});
