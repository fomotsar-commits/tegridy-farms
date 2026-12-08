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
import { base58 } from "@scure/base";
import REGISTRY from "../../../scripts/addresses.json";
import { FX, chain as serveChain } from "../../__tests__/__fixtures__/vault-queue/chain.js";

vi.mock("../ratelimit.js", () => ({
  checkRateLimit: vi.fn(async () => true),
  checkGlobalLimit: vi.fn(async () => true),
}));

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
    expect(q.programs[2]).toMatchObject({ read: true, matches_registry: false });
    expect(q.programs[2].problems.join(" ")).toMatch(/does not exist/i);
  });

  it("reads cheaply: a handful of calls, sliced program reads, no program scan", async () => {
    const { fetchImpl, calls } = chain();
    await readVaultQueue({ fetchImpl, env: ENV, nowMs: () => NOW });
    expect(calls.length).toBeLessThanOrEqual(5);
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
