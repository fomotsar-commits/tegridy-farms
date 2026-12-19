// A Squads v4 vault transaction for any vault index of the team multisig: create it and open
// its proposal, signed by one member. Approving (both members) and executing after the 48 h
// lock happen in the Squads app, by the owner. Encoding copied from
// solana/clmm-localnet/lib/squads.mjs (held there against Squads' own mainnet IDL), with the
// vault index made a parameter; squads-vault-tx.test.mjs holds the two copies together.
import { createHash } from "node:crypto";
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { SQUADS_PROGRAM } from "../../src/lib/rewardFunds/constants.js";

const P = new PublicKey(SQUADS_PROGRAM);
export const disc = (n) => createHash("sha256").update("global:" + n).digest().subarray(0, 8);
const u8 = (n) => Buffer.from([n]);
const u16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};
const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const u64 = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const noMemo = Buffer.from([0]);

export const vaultPda = (multisig, index) =>
  PublicKey.findProgramAddressSync([Buffer.from("multisig"), multisig.toBuffer(), Buffer.from("vault"), u8(index)], P)[0];
export const txPda = (multisig, i) =>
  PublicKey.findProgramAddressSync([Buffer.from("multisig"), multisig.toBuffer(), Buffer.from("transaction"), u64(i)], P)[0];
export const proposalPda = (multisig, i) =>
  PublicKey.findProgramAddressSync([Buffer.from("multisig"), multisig.toBuffer(), Buffer.from("transaction"), u64(i), Buffer.from("proposal")], P)[0];

/** The multisig's threshold, time lock, last transaction index and members (Squads v4 layout). */
export function decodeMultisig(d) {
  const rc = d[94];
  let o = 94 + (rc ? 33 : 1) + 1;
  const n = d.readUInt32LE(o);
  o += 4;
  const members = [];
  for (let i = 0; i < n; i++) {
    members.push({ key: new PublicKey(d.subarray(o, o + 32)).toBase58(), mask: d[o + 32] });
    o += 33;
  }
  return { threshold: d.readUInt16LE(72), timeLock: d.readUInt32LE(74), transactionIndex: Number(d.readBigUInt64LE(78)), staleIndex: Number(d.readBigUInt64LE(86)), members };
}

/** Squads' TransactionMessage: one-byte counts and one-byte (data: two-byte) lengths. */
export function compileMessage(vault, ixs) {
  const metas = new Map();
  const touch = (k, signer, writable) => {
    const s = k.toBase58();
    const m = metas.get(s) || { key: k, signer: false, writable: false };
    m.signer ||= signer;
    m.writable ||= writable;
    metas.set(s, m);
  };
  touch(vault, true, true);
  for (const ix of ixs) {
    for (const a of ix.keys) touch(a.pubkey, a.isSigner, a.isWritable);
    touch(ix.programId, false, false);
  }
  const all = [...metas.values()];
  for (const m of all) if (m.signer && !m.key.equals(vault)) throw new Error(`a vault transaction cannot need signer ${m.key.toBase58()}`);
  const order = (m) => (m.signer ? 0 : 2) + (m.writable ? 0 : 1);
  all.sort((a, b) => order(a) - order(b));
  const index = new Map(all.map((m, i) => [m.key.toBase58(), i]));
  const parts = [
    u8(all.filter((m) => m.signer).length),
    u8(all.filter((m) => m.signer && m.writable).length),
    u8(all.filter((m) => !m.signer && m.writable).length),
    u8(all.length),
    ...all.map((m) => m.key.toBuffer()),
    u8(ixs.length),
    ...ixs.flatMap((ix) => [u8(index.get(ix.programId.toBase58())), u8(ix.keys.length), Buffer.from(ix.keys.map((k) => index.get(k.pubkey.toBase58()))), u16(ix.data.length), Buffer.from(ix.data)]),
    u8(0),
  ];
  return { bytes: Buffer.concat(parts), accounts: all };
}

/**
 * Create vault transaction #i for `vaultIndex` and open its proposal, as `creator` (a member,
 * who pays the two accounts' rent). Nothing is approved here: both members approve in the
 * Squads app, and it can execute only once the multisig's time lock has run.
 */
export function createAndProposeIxs({ multisig, i, vaultIndex, ixs, creator, memo }) {
  const vault = vaultPda(multisig, vaultIndex);
  const msg = compileMessage(vault, ixs);
  const memoBytes = memo ? Buffer.concat([u8(1), u32(Buffer.byteLength(memo)), Buffer.from(memo)]) : noMemo;
  const create = new TransactionInstruction({
    programId: P,
    data: Buffer.concat([disc("vault_transaction_create"), u8(vaultIndex), u8(0), u32(msg.bytes.length), msg.bytes, memoBytes]),
    keys: [
      { pubkey: multisig, isSigner: false, isWritable: true },
      { pubkey: txPda(multisig, i), isSigner: false, isWritable: true },
      { pubkey: creator, isSigner: true, isWritable: false },
      { pubkey: creator, isSigner: true, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
  });
  const propose = new TransactionInstruction({
    programId: P,
    data: Buffer.concat([disc("proposal_create"), u64(i), u8(0)]),
    keys: [
      { pubkey: multisig, isSigner: false, isWritable: false },
      { pubkey: proposalPda(multisig, i), isSigner: false, isWritable: true },
      { pubkey: creator, isSigner: true, isWritable: false },
      { pubkey: creator, isSigner: true, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
  });
  return { vault, msg, ixs: [create, propose] };
}
