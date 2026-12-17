// Takes the fixtures the fair-price tests run on: two of our pools and each one's outside
// reference pool, every account a swap of either touches, and the clock, ALL READ IN ONE
// getMultipleAccounts call, so they are one slot's state. Read-only: it sends nothing.
//
//   node fixtures/snapshot.mjs [rpc url]       (default https://api.mainnet-beta.solana.com)
//
// Each account is written as fixtures/accounts/<address>.bin in the layout Jupiter's test kit
// uses (bincode of solana_account::Account: lamports u64, data length u64, data, owner 32 bytes,
// executable 1 byte, rent_epoch u64), and fixtures/manifest.json names what each one is.
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RPC = process.argv[2] || 'https://api.mainnet-beta.solana.com';
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'accounts');

// Our pool, and its coin's deepest outside pool (frontend/scripts/direct-trip-proof.mjs PAIRS).
const PAIRS = [
  { name: 'BAYLA/SOL', ours: 'ErvzV1NMZmcfAqZtGH4AQhYAjn77nJEworKK1mYPz5w4', venue: 'pumpswap', outside: '8z52phbctYyW8FsMbbz9KeWY2n1W4ucGJc9vCsjYpK2n' },
  { name: 'BIG BRAIN/SOL', ours: '3YRW6wJscukRaWutB6QgPwtK1EQM9KA7CXcXTtmN3GJK', venue: 'amm_v4', outside: '2wCvQzD9YgWCzMPRxAmfd4vrsiz99ko1QhCwG7sbRztW' },
];
const CLOCK = 'SysvarC1ock11111111111111111111111111111111';

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = '';
  while (n > 0n) {
    s = ALPHABET[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = '1' + s;
  }
  return s;
}
function unb58(s) {
  let n = 0n;
  for (const c of s) n = n * 58n + BigInt(ALPHABET.indexOf(c));
  const out = [];
  while (n > 0n) {
    out.unshift(Number(n % 256n));
    n /= 256n;
  }
  for (const c of s) {
    if (c !== '1') break;
    out.unshift(0);
  }
  return Uint8Array.from(out);
}
const key = (data, at) => b58(data.subarray(at, at + 32));

async function rpc(method, params) {
  const r = await fetch(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${JSON.stringify(j.error).slice(0, 300)}`);
  return j.result;
}
async function read(keys) {
  const r = await rpc('getMultipleAccounts', [keys, { encoding: 'base64', commitment: 'confirmed' }]);
  return {
    slot: r.context.slot,
    accounts: r.value.map((v, i) => {
      if (!v) throw new Error(`${keys[i]} does not exist`);
      // JSON carries u64::MAX (every rent-exempt account's rent epoch) as a float just over it.
      const rentEpoch = BigInt(v.rentEpoch) >= 2n ** 64n - 1n ? 2n ** 64n - 1n : BigInt(v.rentEpoch);
      return { key: keys[i], lamports: BigInt(v.lamports), data: Buffer.from(v.data[0], 'base64'), owner: v.owner, executable: v.executable, rentEpoch };
    }),
  };
}

// Round 1: the pools, to learn which accounts round 2 needs.
const first = await read(PAIRS.flatMap((p) => [p.ours, p.outside]));
const byKey = new Map(first.accounts.map((a) => [a.key, a]));
const roles = {};
const want = new Set([CLOCK]);
for (const p of PAIRS) {
  const ours = byKey.get(p.ours).data;
  const o = {
    amm_config: key(ours, 8), vault_0: key(ours, 72), vault_1: key(ours, 104),
    mint_0: key(ours, 168), mint_1: key(ours, 200), observation: key(ours, 296),
  };
  const out = byKey.get(p.outside).data;
  // PumpSwap Pool: base mint 43, quote mint 75, base vault 139, quote vault 171.
  // Raydium AMM v4 AmmInfo: coin vault 336, pc vault 368, coin mint 400, pc mint 432.
  const r = p.venue === 'pumpswap'
    ? { mint_a: key(out, 43), mint_b: key(out, 75), vault_a: key(out, 139), vault_b: key(out, 171) }
    : { mint_a: key(out, 400), mint_b: key(out, 432), vault_a: key(out, 336), vault_b: key(out, 368) };
  const vaultFor = (mint) => (mint === r.mint_a ? r.vault_a : mint === r.mint_b ? r.vault_b : null);
  const ref = { pool: p.outside, venue: p.venue, vault_0: vaultFor(o.mint_0), vault_1: vaultFor(o.mint_1) };
  if (!ref.vault_0 || !ref.vault_1) throw new Error(`${p.name}: the outside pool does not hold our two mints`);
  roles[p.name] = { pool: p.ours, ...o, reference: ref };
  for (const k of [p.ours, ...Object.values(o), p.outside, ref.vault_0, ref.vault_1]) want.add(k);
}

// Round 2: everything at once, one slot.
const second = await read([...want]);
mkdirSync(OUT, { recursive: true });
for (const a of second.accounts) {
  const head = Buffer.alloc(16);
  head.writeBigUInt64LE(a.lamports, 0);
  head.writeBigUInt64LE(BigInt(a.data.length), 8);
  const tail = Buffer.alloc(41);
  Buffer.from(unb58(a.owner)).copy(tail, 0);
  tail[32] = a.executable ? 1 : 0;
  tail.writeBigUInt64LE(a.rentEpoch, 33);
  writeFileSync(join(OUT, `${a.key}.bin`), Buffer.concat([head, a.data, tail]));
}
const amountOf = (k) => second.accounts.find((a) => a.key === k).data.readBigUInt64LE(64).toString();
for (const [name, r] of Object.entries(roles)) {
  r.amounts = {
    vault_0: amountOf(r.vault_0), vault_1: amountOf(r.vault_1),
    reference_vault_0: amountOf(r.reference.vault_0), reference_vault_1: amountOf(r.reference.vault_1),
  };
  console.log(name, JSON.stringify(r.amounts));
}
writeFileSync(join(HERE, 'manifest.json'), JSON.stringify({ slot: second.slot, rpc: RPC, read: 'getMultipleAccounts, one call, commitment confirmed', pools: roles }, null, 2) + '\n');
console.log(`wrote ${second.accounts.length} accounts at slot ${second.slot}`);
