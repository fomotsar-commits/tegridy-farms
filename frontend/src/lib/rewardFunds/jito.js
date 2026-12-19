// Jito's merkle distributor, encoded by hand from its source (jito-foundation/distributor @
// 2cf79f6, Anchor): the same program that paid the JTO airdrop, deployed at JITO_DISTRIBUTOR
// with no upgrade authority, so its rules cannot change under a claim list. Classic SPL coins
// only (it names the Token program, not Token-2022).
//
// jito.test.ts holds these encodings against a real mainnet claim from the JTO airdrop.
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import { ATA_PROGRAM, JITO_DISTRIBUTOR, TOKEN_PROGRAM } from './constants.js';
import { addressBytes, fromHex } from './merkle.js';

const PROGRAM = new PublicKey(JITO_DISTRIBUTOR);
const TOKEN = new PublicKey(TOKEN_PROGRAM);
const ATA = new PublicKey(ATA_PROGRAM);

// Anchor's tags: the first 8 bytes of sha256("global:<call>") / sha256("account:<Name>").
export const TAG = Object.freeze({
  newDistributor: '208b70ab0002e19b',
  newClaim: '4eb1627bd215bb53',
  clawback: '6f5c8e4f21ea521b',
  setAdmin: 'fba300345bc2bb5c',
  distributorAccount: '4d778b4654f70c1a',
  claimStatusAccount: '16b7f99df75f9660',
});

const hex = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));
const u64 = (v) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(v), true);
  return b;
};
const i64 = (v) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, BigInt(v), true);
  return b;
};
const u32 = (v) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v, true);
  return b;
};
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
const pk = (a) => (a instanceof PublicKey ? a : new PublicKey(a));

/** The distributor for one (mint, version): seeds ["MerkleDistributor", mint, u64le(version)]. */
export function distributorPda(mint, version) {
  return PublicKey.findProgramAddressSync([new TextEncoder().encode('MerkleDistributor'), pk(mint).toBytes(), u64(version)], PROGRAM)[0];
}

/** A wallet's claim record in one distributor: seeds ["ClaimStatus", claimant, distributor]. */
export function claimStatusPda(claimant, distributor) {
  return PublicKey.findProgramAddressSync([new TextEncoder().encode('ClaimStatus'), pk(claimant).toBytes(), pk(distributor).toBytes()], PROGRAM)[0];
}

/** The associated token account of `owner` for a classic-SPL `mint` (owner may be a PDA). */
export function classicAta(owner, mint) {
  return PublicKey.findProgramAddressSync([pk(owner).toBytes(), TOKEN.toBytes(), pk(mint).toBytes()], ATA)[0];
}

/**
 * new_distributor. The admin signs and pays; the program creates the distributor and its token
 * vault (the distributor's ATA). Timestamps must all be in the future when it lands, and the
 * claw-back at least a day after the end.
 */
export function newDistributorIx({ version, root, maxTotalClaim, maxNumNodes, startTs, endTs, clawbackStartTs, mint, clawbackReceiver, admin }) {
  const distributor = distributorPda(mint, version);
  return new TransactionInstruction({
    programId: PROGRAM,
    keys: [
      { pubkey: distributor, isSigner: false, isWritable: true },
      { pubkey: pk(clawbackReceiver), isSigner: false, isWritable: true },
      { pubkey: pk(mint), isSigner: false, isWritable: false },
      { pubkey: classicAta(distributor, mint), isSigner: false, isWritable: true },
      { pubkey: pk(admin), isSigner: true, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: ATA, isSigner: false, isWritable: false },
      { pubkey: TOKEN, isSigner: false, isWritable: false },
    ],
    data: concat(hex(TAG.newDistributor), u64(version), fromHex(root), u64(maxTotalClaim), u64(maxNumNodes), i64(startTs), i64(endTs), i64(clawbackStartTs)),
  });
}

/** set_admin: hands the distributor's admin (who may change the claw-back receiver) to `newAdmin`. */
export function setAdminIx({ distributor, admin, newAdmin }) {
  return new TransactionInstruction({
    programId: PROGRAM,
    keys: [
      { pubkey: pk(distributor), isSigner: false, isWritable: true },
      { pubkey: pk(admin), isSigner: true, isWritable: true },
      { pubkey: pk(newAdmin), isSigner: false, isWritable: true },
    ],
    data: hex(TAG.setAdmin),
  });
}

/** new_claim: pays `amount` to the claimant's own token account. The claimant signs and pays the claim record's rent. */
export function newClaimIx({ distributor, mint, claimant, amount, proof }) {
  const d = pk(distributor);
  return new TransactionInstruction({
    programId: PROGRAM,
    keys: [
      { pubkey: d, isSigner: false, isWritable: true },
      { pubkey: claimStatusPda(claimant, d), isSigner: false, isWritable: true },
      { pubkey: classicAta(d, mint), isSigner: false, isWritable: true },
      { pubkey: classicAta(claimant, mint), isSigner: false, isWritable: true },
      { pubkey: pk(claimant), isSigner: true, isWritable: true },
      { pubkey: TOKEN, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: concat(hex(TAG.newClaim), u64(amount), u64(0), u32(proof.length), ...proof.map(fromHex)),
  });
}

/** clawback: after its date, anyone may send what is left back to the claw-back receiver. */
export function clawbackIx({ distributor, mint, receiver, signer }) {
  const d = pk(distributor);
  return new TransactionInstruction({
    programId: PROGRAM,
    keys: [
      { pubkey: d, isSigner: false, isWritable: true },
      { pubkey: classicAta(d, mint), isSigner: false, isWritable: true },
      { pubkey: pk(receiver), isSigner: false, isWritable: true },
      { pubkey: pk(signer), isSigner: true, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN, isSigner: false, isWritable: false },
    ],
    data: hex(TAG.clawback),
  });
}

/** A distributor account (Borsh): the fields a payout and a claim check. */
export function decodeDistributor(data) {
  const d = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (d.length < 8 + 1 + 8 + 32 * 3 + 8 * 7 + 32 * 2 + 1) throw new Error('not a distributor account: too short');
  const tag = Array.from(d.subarray(0, 8), (x) => x.toString(16).padStart(2, '0')).join('');
  if (tag !== TAG.distributorAccount) throw new Error('not a distributor account');
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const key = (o) => new PublicKey(d.subarray(o, o + 32)).toBase58();
  let o = 8;
  const bump = d[o];
  o += 1;
  const version = v.getBigUint64(o, true);
  o += 8;
  const root = Array.from(d.subarray(o, o + 32), (x) => x.toString(16).padStart(2, '0')).join('');
  o += 32;
  const mint = key(o);
  o += 32;
  const tokenVault = key(o);
  o += 32;
  const n = () => {
    const x = v.getBigUint64(o, true);
    o += 8;
    return x;
  };
  const s = () => {
    const x = v.getBigInt64(o, true);
    o += 8;
    return x;
  };
  const maxTotalClaim = n();
  const maxNumNodes = n();
  const totalAmountClaimed = n();
  const numNodesClaimed = n();
  const startTs = s();
  const endTs = s();
  const clawbackStartTs = s();
  const clawbackReceiver = key(o);
  o += 32;
  const admin = key(o);
  o += 32;
  const clawedBack = d[o] === 1;
  return { bump, version, root, mint, tokenVault, maxTotalClaim, maxNumNodes, totalAmountClaimed, numNodesClaimed, startTs, endTs, clawbackStartTs, clawbackReceiver, admin, clawedBack };
}

/** Whether `address` is a 32-byte base58 key (kept here so callers need no web3.js for it). */
export const isAddress = (address) => {
  try {
    addressBytes(address);
    return true;
  } catch {
    return false;
  }
};
