// @vitest-environment node
// The vault-transaction encoder, held against a real proposal of the team multisig on mainnet
// (squads-vault-tx.fixtures.json: one vault_transaction_create and its proposal_create).
import { readFileSync } from "node:fs";
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { compileMessage, createAndProposeIxs, disc, proposalPda, txPda, vaultPda } from "./squads-vault-tx.mjs";
import { FUNDS, SQUADS_PROGRAM, TEAM_MULTISIG, TREASURY_VAULT } from "../../src/lib/rewardFunds/constants.js";

const F = JSON.parse(readFileSync(new URL("./squads-vault-tx.fixtures.json", import.meta.url), "utf-8"));
const MS = new PublicKey(TEAM_MULTISIG);

/** Squads' TransactionMessage, read back: header, keys, instructions (lookups must be none). */
function readMessage(b) {
  let o = 0;
  const u8 = () => b[o++];
  const [signers, writableSigners, writableNonSigners] = [u8(), u8(), u8()];
  const n = u8();
  const keys = [];
  for (let i = 0; i < n; i++, o += 32) keys.push(new PublicKey(b.subarray(o, o + 32)).toBase58());
  const flags = (i) => ({ signer: i < signers, writable: i < signers ? i < writableSigners : i < signers + writableNonSigners });
  const ixs = [];
  for (let k = u8(); k > 0; k--) {
    const program = keys[u8()];
    const accounts = [];
    for (let m = u8(); m > 0; m--) {
      const i = u8();
      accounts.push({ key: keys[i], ...flags(i) });
    }
    const len = b.readUInt16LE(o);
    o += 2;
    ixs.push({ program, accounts, data: Buffer.from(b.subarray(o, o + len)).toString("hex") });
    o += len;
  }
  const lookups = u8();
  return { signers, writableSigners, writableNonSigners, keys, ixs, lookups, rest: b.length - o };
}

/** The create instruction's arguments: vault index, ephemeral signers, message, memo. */
function readCreate(hex) {
  const b = Buffer.from(hex, "hex");
  expect(b.subarray(0, 8).toString("hex")).toBe(disc("vault_transaction_create").toString("hex"));
  const len = b.readUInt32LE(10);
  const message = b.subarray(14, 14 + len);
  const memo = b.subarray(14 + len);
  return { vaultIndex: b[8], ephemeral: b[9], message, memo };
}

describe("a real proposal of the team multisig", () => {
  const create = F.vault_transaction_create;
  const propose = F.proposal_create;
  const index = Number(Buffer.from(propose.data, "hex").readBigUInt64LE(8));

  it("is laid out as we write it", () => {
    expect(propose.data.slice(0, 16)).toBe(disc("proposal_create").toString("hex"));
    expect(create.accounts[0]).toBe(TEAM_MULTISIG);
    expect(create.accounts[1]).toBe(txPda(MS, index).toBase58());
    expect(propose.accounts[0]).toBe(TEAM_MULTISIG);
    expect(propose.accounts[1]).toBe(proposalPda(MS, index).toBase58());
    expect(create.accounts[4]).toBe(SystemProgram.programId.toBase58());
    const c = readCreate(create.data);
    expect(c.vaultIndex).toBe(0);
    expect(c.ephemeral).toBe(0);
    const m = readMessage(c.message);
    expect(m.lookups).toBe(0);
    expect(m.rest).toBe(0);
    // The vault is the one signer, first.
    expect(m.keys[0]).toBe(TREASURY_VAULT);
    expect(m.signers).toBe(1);
  });

  it("compiles back to the same instructions with the same signer and writable flags", () => {
    const real = readMessage(readCreate(create.data).message);
    const ixs = real.ixs.map(
      (ix) =>
        new TransactionInstruction({
          programId: new PublicKey(ix.program),
          keys: ix.accounts.map((a) => ({ pubkey: new PublicKey(a.key), isSigner: a.signer, isWritable: a.writable })),
          data: Buffer.from(ix.data, "hex"),
        }),
    );
    const ours = readMessage(compileMessage(new PublicKey(TREASURY_VAULT), ixs).bytes);
    expect(ours.ixs).toEqual(real.ixs);
    expect([ours.signers, ours.writableSigners, ours.writableNonSigners]).toEqual([real.signers, real.writableSigners, real.writableNonSigners]);
    expect([...ours.keys].sort()).toEqual([...real.keys].sort());
    expect(ours.rest).toBe(0);
  });
});

describe("a reward-fund proposal", () => {
  const member = new PublicKey(Buffer.alloc(32, 7)); // a made-up member
  const transfer = SystemProgram.transfer({ fromPubkey: new PublicKey(FUNDS.stakers.address), toPubkey: member, lamports: 5 });

  it("signs as the fund's own vault, not the treasury's", () => {
    expect(vaultPda(MS, 1).toBase58()).toBe(FUNDS.stakers.address);
    expect(vaultPda(MS, 2).toBase58()).toBe(FUNDS.lps.address);
    const { vault, ixs, msg } = createAndProposeIxs({ multisig: MS, i: 7, vaultIndex: 1, ixs: [transfer], creator: member, memo: "reward funds 2026-12" });
    expect(vault.toBase58()).toBe(FUNDS.stakers.address);
    const c = readCreate(Buffer.from(ixs[0].data).toString("hex"));
    expect(c.vaultIndex).toBe(1);
    expect(c.ephemeral).toBe(0);
    expect(Buffer.compare(c.message, msg.bytes)).toBe(0);
    // memo: Some(String) = 1, u32 length, bytes.
    expect(c.memo.toString("hex")).toBe(Buffer.concat([Buffer.from([1, 20, 0, 0, 0]), Buffer.from("reward funds 2026-12")]).toString("hex"));
    expect(readMessage(msg.bytes).keys[0]).toBe(FUNDS.stakers.address);
    expect(ixs[0].keys.map((k) => k.pubkey.toBase58())).toEqual([TEAM_MULTISIG, txPda(MS, 7).toBase58(), member.toBase58(), member.toBase58(), SystemProgram.programId.toBase58()]);
    expect(ixs[1].keys[1].pubkey.toBase58()).toBe(proposalPda(MS, 7).toBase58());
    expect(ixs[0].programId.toBase58()).toBe(SQUADS_PROGRAM);
  });

  it("refuses an instruction that needs any other signer", () => {
    const other = SystemProgram.transfer({ fromPubkey: member, toPubkey: member, lamports: 1 });
    expect(() => compileMessage(new PublicKey(FUNDS.lps.address), [other])).toThrow(/cannot need signer/);
  });
});
