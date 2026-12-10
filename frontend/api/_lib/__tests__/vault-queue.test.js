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
import { FX, chain as serveChain } from "../../__tests__/__fixtures__/vault-queue/chain.js";

vi.mock("../ratelimit.js", () => ({
  checkRateLimit: vi.fn(async () => true),
  checkGlobalLimit: vi.fn(async () => true),
  takeGlobalToken: vi.fn(async () => true),
}));
const { takeGlobalToken } = await import("../ratelimit.js");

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
    const programs = calls.find((c) => c.n === 8);
    expect(programs.slice).toEqual({ offset: 0, length: 45 });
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
    expect(describeConfigAction({ tag: 3, newTimeLock: 0 }).say).toMatch(/0 seconds|no wait/i);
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

  it("every named account is a registry row at its whole address", () => {
    for (const [address, { id }] of Object.entries(KNOWN_ACCOUNTS)) {
      expect(row(id)?.address, id).toBe(address);
    }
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
    // range collect_remaining_rewards.rs: reward_funder, funder_token_account, pool_state, ...
    ["collect_remaining_rewards", "the pool", CLMM, [SIGNER, OTHER, NAMED, MORE], [0]],
    // range set_reward_params.rs: authority, amm_config, pool_state, operation_state, ...
    ["set_reward_params", "the pool", CLMM, [SIGNER, OTHER, NAMED, MORE], [0, ...u64(1), ...u64(0), ...u64(1_765_000_000), ...u64(1_766_000_000)]],
    // The lock ladder (idl/bayla_ladder.json): the pool is second, after the key that signs...
    ["propose_authority", "the ladder", LADDER, [SIGNER, NAMED], [...base58.decode(MORE)]],
    ["accept_authority", "the ladder", LADDER, [SIGNER, NAMED], []],
    ["propose_cap_raise", "the ladder", LADDER, [SIGNER, NAMED], u64(5)],
    ["cancel_cap_raise", "the ladder", LADDER, [SIGNER, NAMED], []],
    ["raise_wallet_cap", "the ladder", LADDER, [SIGNER, NAMED], u64(5)],
    ["declare_degraded", "the ladder", LADDER, [SIGNER, NAMED], []],
    ["notify_reward", "the ladder", LADDER, [SIGNER, NAMED, OTHER, MORE], [...u64(5), ...u64(1)]],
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
  multisig: (keys) => keys.length === 1 && keys[0] === MULTISIG,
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
  const RPC_ERROR = JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32005, message: "Node is unhealthy" } });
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
    expect(right.multisig).toMatchObject({ read: true, time_lock_secs: 3_600, matches_registry: false, problems: ["timeLock is 3600, the registry says 172800"] });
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
    expect(r.body.detail).toMatch(/rules changed/);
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
  const RPC_ERROR = JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32005, message: "Node is unhealthy" } });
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
