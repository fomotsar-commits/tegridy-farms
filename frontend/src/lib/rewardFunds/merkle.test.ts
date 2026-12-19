// @vitest-environment node
// The claim list's tree, held against a second copy written straight from Jito's Rust
// (merkle-tree/src/merkle_tree.rs with sorted hashes; verify/src/lib.rs), using Node's own
// sha256 rather than WebCrypto, so a slip in one copy shows as a different root.
import { createHash } from 'node:crypto';
import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from 'vitest';
import { addressBytes, buildTree, fromHex, leafHash, toHex, verifyClaim } from './merkle.js';

const sha = (...parts: Uint8Array[]) => {
  const h = createHash('sha256');
  for (const p of parts) h.update(p);
  return new Uint8Array(h.digest());
};
const le64 = (v: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(v);
  return new Uint8Array(b);
};
const cmp = (a: Uint8Array, b: Uint8Array) => Buffer.compare(Buffer.from(a), Buffer.from(b));

// Jito: hash_leaf!(hashv(&[claimant, unlocked.to_le_bytes(), locked.to_le_bytes()]))
const refLeaf = (claimant: string, amount: bigint) => sha(Uint8Array.of(0), sha(new PublicKey(claimant).toBytes(), le64(amount), le64(0n)));
// Jito: if lsib <= rsib { hash_intermediate!(lsib, rsib) } else { hash_intermediate!(rsib, lsib) }
const refNode = (l: Uint8Array, r: Uint8Array) => (cmp(l, r) <= 0 ? sha(Uint8Array.of(1), l, r) : sha(Uint8Array.of(1), r, l));
function refRoot(leaves: Uint8Array[]) {
  let level = leaves;
  while (level.length > 1) {
    const next = [];
    // "Duplicate last entry if the level length is odd"
    for (let i = 0; i < level.length; i += 2) next.push(refNode(level[i], level[i + 1] ?? level[i]));
    level = next;
  }
  return toHex(level[0]);
}

const wallet = (i: number) => Keypair.fromSeed(createHash("sha256").update(`wallet ${i}`).digest()).publicKey.toBase58();
const entries = (n: number) => Array.from({ length: n }, (_, i) => ({ claimant: wallet(i), amount: BigInt(1_000 + i * 7) }));

describe('the claim tree', () => {
  it('hashes a leaf as Jito does', async () => {
    const w = wallet(1);
    expect(toHex(await leafHash(w, 123456789n))).toBe(toHex(refLeaf(w, 123456789n)));
  });

  it('gives the root Jito would, for every list size from 1 to 17', { timeout: 60_000 }, async () => {
    for (let n = 1; n <= 17; n++) {
      const list = entries(n);
      const tree = await buildTree(list);
      const sorted = list.map((e) => refLeaf(e.claimant, e.amount)).sort(cmp);
      expect(tree.root, `${n} wallets`).toBe(refRoot(sorted));
      for (const c of tree.claims) expect(await verifyClaim(tree.root, c.claimant, c.amount, c.proof)).toBe(true);
    }
  });

  it('refuses a proof for a different amount or a different wallet', async () => {
    const tree = await buildTree(entries(5));
    const c = tree.claims[2];
    expect(await verifyClaim(tree.root, c.claimant, BigInt(c.amount) + 1n, c.proof)).toBe(false);
    expect(await verifyClaim(tree.root, wallet(99), c.amount, c.proof)).toBe(false);
    const bent = [...c.proof];
    bent[0] = bent[0].replace(/^./, (x) => (x === '0' ? '1' : '0'));
    expect(await verifyClaim(tree.root, c.claimant, c.amount, bent)).toBe(false);
  });

  it('refuses a wallet listed twice, a zero amount and an empty list', async () => {
    await expect(buildTree([...entries(2), entries(1)[0]])).rejects.toThrow(/twice/);
    await expect(buildTree([{ claimant: wallet(1), amount: 0n }])).rejects.toThrow(/non-positive/);
    await expect(buildTree([])).rejects.toThrow(/at least one/);
  });

  it('gives the same root whatever order the wallets come in', async () => {
    const list = entries(9);
    expect((await buildTree(list)).root).toBe((await buildTree([...list].reverse())).root);
  });

  it('reads addresses as their 32 bytes and refuses anything else', () => {
    const w = wallet(3);
    expect(toHex(addressBytes(w))).toBe(toHex(new PublicKey(w).toBytes()));
    expect(toHex(addressBytes('11111111111111111111111111111111'))).toBe('00'.repeat(32));
    expect(() => addressBytes('0OIl')).toThrow();
    expect(() => addressBytes('1111111111111111111111111111111')).toThrow();
    expect(() => fromHex('abc')).toThrow();
  });
});
