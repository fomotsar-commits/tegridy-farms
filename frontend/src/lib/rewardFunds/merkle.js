// The claim list's merkle tree, in the exact shape Jito's distributor checks
// (jito-foundation/distributor @ 2cf79f6, new_claim.rs and verify/src/lib.rs):
//
//   leaf  = sha256(0x00 ‖ sha256(claimant ‖ u64le(amount_unlocked) ‖ u64le(amount_locked)))
//   node  = sha256(0x01 ‖ lower ‖ higher), the two children ordered byte by byte
//
// Built as Jito's own merkle-tree crate builds it (merkle-tree/src/merkle_tree.rs, sorted
// hashes): paired level by level, and a level of odd length pairs its last node with itself.
// Leaves go in sorted by hash, so the same list always gives the same root. Every amount here
// is unlocked (amount_locked = 0): no vesting.
//
// No imports: sha256 is WebCrypto's (browsers, and Node 20+ as globalThis.crypto), and base58
// is decoded locally, so the site, the scripts and the tests share one copy.

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** A base58 Solana address as its 32 bytes. Throws on anything else. */
export function addressBytes(address) {
  let n = 0n;
  for (const ch of String(address)) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error(`not a base58 address: ${address}`);
    n = n * 58n + BigInt(i);
  }
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  if (n !== 0n) throw new Error(`not a 32-byte address: ${address}`);
  let zeros = 0;
  while (zeros < address.length && address[zeros] === '1') zeros++;
  let lead = 0;
  while (lead < 32 && out[lead] === 0) lead++;
  if (zeros !== lead) throw new Error(`not a 32-byte address: ${address}`);
  return out;
}

function u64le(v) {
  const b = new Uint8Array(8);
  let n = BigInt(v);
  if (n < 0n || n > 0xffffffffffffffffn) throw new Error(`not a u64: ${v}`);
  for (let i = 0; i < 8; i++) {
    b[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return b;
}

async function sha256(...parts) {
  const len = parts.reduce((s, p) => s + p.length, 0);
  const buf = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    buf.set(p, o);
    o += p.length;
  }
  return new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', buf));
}

function compare(a, b) {
  for (let i = 0; i < 32; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

export const toHex = (bytes) => Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join('');
export function fromHex(hex) {
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error(`not a 32-byte hex string: ${hex}`);
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** One wallet's leaf. */
export async function leafHash(claimant, amount) {
  const inner = await sha256(addressBytes(claimant), u64le(amount), u64le(0));
  return sha256(new Uint8Array([0]), inner);
}

async function parent(a, b) {
  return compare(a, b) <= 0 ? sha256(new Uint8Array([1]), a, b) : sha256(new Uint8Array([1]), b, a);
}

/**
 * Build the tree for `entries` ([{ claimant, amount }], amounts as bigint or decimal string).
 * One leaf per wallet: a repeated wallet is refused (the program keys a claim by wallet, so a
 * second leaf for it could never be claimed). Returns the root and each wallet's proof (hex).
 */
export async function buildTree(entries) {
  if (!entries.length) throw new Error('a claim list needs at least one wallet');
  const seen = new Set();
  const leaves = [];
  for (const e of entries) {
    if (seen.has(e.claimant)) throw new Error(`wallet ${e.claimant} is listed twice`);
    seen.add(e.claimant);
    const amount = BigInt(e.amount);
    if (amount <= 0n) throw new Error(`wallet ${e.claimant} has a non-positive amount`);
    leaves.push({ claimant: e.claimant, amount, hash: await leafHash(e.claimant, amount) });
  }
  leaves.sort((x, y) => compare(x.hash, y.hash));
  const proofs = leaves.map(() => []);
  // positions[i] = which node of the current level leaf i sits under.
  let level = leaves.map((l) => l.hash);
  let positions = leaves.map((_, i) => i);
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      // "Duplicate last entry if the level length is odd" (Jito's merkle_tree.rs).
      next.push(await parent(level[i], i + 1 < level.length ? level[i + 1] : level[i]));
    }
    positions = positions.map((p, leaf) => {
      const sibling = p ^ 1;
      proofs[leaf].push(toHex(level[sibling < level.length ? sibling : p]));
      return p >> 1;
    });
    level = next;
  }
  return {
    root: toHex(level[0]),
    claims: leaves.map((l, i) => ({ claimant: l.claimant, amount: l.amount.toString(), proof: proofs[i] })),
  };
}

/** Jito's verify, step for step: does `proof` walk this wallet's leaf to `root`? */
export async function verifyClaim(root, claimant, amount, proof) {
  let h = await leafHash(claimant, amount);
  for (const hex of proof) h = await parent(h, fromHex(hex));
  return toHex(h) === root;
}
