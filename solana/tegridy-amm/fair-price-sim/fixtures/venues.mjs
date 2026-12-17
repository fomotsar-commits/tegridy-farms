// Takes what tests/rehearsal.rs needs beyond the snapshot: the outside venues' own programs
// (PumpSwap, its fee program, Raydium AMM v4) and the accounts a PumpSwap swap on BAYLA's
// reference pool reads besides the pool and its vaults (its global config, a protocol fee
// recipient and its token account, the coin creator's vault, the volume accumulator, the fee
// config, and the three every trade has passed last since 2026-11: the pool's v2 address, a
// buyback fee recipient and its token account; PumpSwap's published IDL does not list them yet,
// the robot's frontend/src/lib/solana/keeper/directLegs.ts does). Read-only: it sends nothing.
//
//   node fixtures/venues.mjs [rpc url]       (default https://api.mainnet-beta.solana.com)
//
// Writes fixtures/venues/accounts/<address>.bin (snapshot.mjs's layout) and
// fixtures/venues/programs/<program id>.so. The programs are other teams' builds, so they are
// not kept in this repository (.gitignore): run this before `cargo test -- --ignored rehearsal`.
// The pools and vaults themselves stay the snapshot's (fixtures/accounts), so the rehearsal
// starts from slot 482,219,461's prices; the config accounts read here are a later slot's.
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const RPC = process.argv[2] || 'https://api.mainnet-beta.solana.com';
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'venues');

const PUMPSWAP = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const PUMP_FEES = 'pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ';
const AMM_V4 = '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8';
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const WSOL = 'So11111111111111111111111111111111111111112';
const BAYLA_REFERENCE = '8z52phbctYyW8FsMbbz9KeWY2n1W4ucGJc9vCsjYpK2n';
// One of PumpSwap's buyback fee recipients (directLegs.ts PUMP_BUYBACK_RECIPIENTS).
const BUYBACK_RECIPIENT = '5YxQFdt3Tr9zJLvkFccqXVUwhdTWJQc1fFg2YPbxvxeD';
// PumpSwap's IDL (on chain, anchor:idl): the fee config's second seed.
const FEE_CONFIG_SEED = [12, 20, 222, 252, 130, 94, 198, 118, 148, 37, 8, 24, 187, 101, 64, 101, 244, 41, 141, 49, 86, 213, 113, 180, 212, 248, 9, 12, 24, 233, 168, 99];

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = '';
  while (n > 0n) { s = ALPHABET[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; s = '1' + s; }
  return s;
}
function unb58(s) {
  let n = 0n;
  for (const c of s) n = n * 58n + BigInt(ALPHABET.indexOf(c));
  const out = [];
  while (n > 0n) { out.unshift(Number(n % 256n)); n /= 256n; }
  for (const c of s) { if (c !== '1') break; out.unshift(0); }
  return Uint8Array.from(out);
}
const key = (data, at) => b58(data.subarray(at, at + 32));

// Program-derived addresses: sha256(seeds, bump, program, "ProgramDerivedAddress") off the
// ed25519 curve. The curve check is the one in tweetnacl's unpack (RFC 8032 decoding).
const P = 2n ** 255n - 19n;
const D = (-121665n * modInv(121666n)) % P;
function modPow(b, e) { let r = 1n; b %= P; while (e > 0n) { if (e & 1n) r = (r * b) % P; b = (b * b) % P; e >>= 1n; } return r; }
function modInv(x) { return modPow(((x % P) + P) % P, P - 2n); }
function onCurve(bytes) {
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) + BigInt(i === 31 ? bytes[i] & 0x7f : bytes[i]);
  if (y >= P) return false;
  const y2 = (y * y) % P;
  const u = (y2 - 1n + P) % P;
  const v = (D * y2 + 1n) % P;
  const x2 = (u * modInv(v)) % P;
  if (x2 === 0n) return (bytes[31] & 0x80) === 0;
  return modPow(x2, (P - 1n) / 2n) === 1n;
}
function pda(seeds, program) {
  for (let bump = 255; bump >= 0; bump--) {
    const h = createHash('sha256');
    for (const s of seeds) h.update(Buffer.from(s));
    h.update(Buffer.from([bump]));
    h.update(Buffer.from(unb58(program)));
    h.update(Buffer.from('ProgramDerivedAddress'));
    const d = h.digest();
    if (!onCurve(d)) return b58(d);
  }
  throw new Error('no bump');
}
const ata = (owner, mint, tokenProgram = TOKEN) => pda([unb58(owner), unb58(tokenProgram), unb58(mint)], ATA_PROGRAM);

async function rpc(method, params) {
  for (let wait = 500; ; wait *= 2) {
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    if (r.status === 429) { await new Promise((s) => setTimeout(s, wait)); continue; }
    const j = await r.json();
    if (j.error) throw new Error(`${method}: ${JSON.stringify(j.error).slice(0, 300)}`);
    return j.result;
  }
}
async function read(keys) {
  const r = await rpc('getMultipleAccounts', [keys, { encoding: 'base64', commitment: 'confirmed' }]);
  return { slot: r.context.slot, accounts: r.value.map((v, i) => (v ? { key: keys[i], ...v, data: Buffer.from(v.data[0], 'base64') } : { key: keys[i], missing: true })) };
}
function write(dir, a) {
  const rentEpoch = BigInt(a.rentEpoch) >= 2n ** 64n - 1n ? 2n ** 64n - 1n : BigInt(a.rentEpoch);
  const head = Buffer.alloc(16);
  head.writeBigUInt64LE(BigInt(a.lamports), 0);
  head.writeBigUInt64LE(BigInt(a.data.length), 8);
  const tail = Buffer.alloc(41);
  Buffer.from(unb58(a.owner)).copy(tail, 0);
  tail[32] = a.executable ? 1 : 0;
  tail.writeBigUInt64LE(rentEpoch, 33);
  writeFileSync(join(dir, `${a.key}.bin`), Buffer.concat([head, a.data, tail]));
}

// The coin creator and the fee recipients come from the pool and the global config.
const snapshotPool = readFileSync(join(HERE, 'accounts', `${BAYLA_REFERENCE}.bin`));
const poolData = snapshotPool.subarray(16, 16 + Number(snapshotPool.readBigUInt64LE(8)));
const coinCreator = key(poolData, 211);
const globalConfig = pda([Buffer.from('global_config')], PUMPSWAP);
const first = await read([globalConfig]);
const gc = first.accounts[0].data;
// GlobalConfig: admin 8, lp fee 40, protocol fee 48, disable flags 56, recipients 57 (8 keys).
const recipient = key(gc, 57);
const creatorVault = pda([Buffer.from('creator_vault'), unb58(coinCreator)], PUMPSWAP);
const want = {
  global_config: globalConfig,
  protocol_fee_recipient: recipient,
  protocol_fee_recipient_token_account: ata(recipient, WSOL),
  coin_creator_vault_authority: creatorVault,
  coin_creator_vault_ata: ata(creatorVault, WSOL),
  global_volume_accumulator: pda([Buffer.from('global_volume_accumulator')], PUMPSWAP),
  fee_config: pda([Buffer.from('fee_config'), Buffer.from(FEE_CONFIG_SEED)], PUMP_FEES),
  event_authority: pda([Buffer.from('__event_authority')], PUMPSWAP),
  pool_v2: pda([Buffer.from('pool-v2'), unb58(key(poolData, 43))], PUMPSWAP),
  buyback_fee_recipient: BUYBACK_RECIPIENT,
  buyback_fee_recipient_token_account: ata(BUYBACK_RECIPIENT, WSOL),
};
const second = await read(Object.values(want));
mkdirSync(join(OUT, 'accounts'), { recursive: true });
mkdirSync(join(OUT, 'programs'), { recursive: true });
const manifest = { slot: second.slot, rpc: RPC, pumpswap: {}, programs: {} };
for (const [role, k] of Object.entries(want)) {
  const a = second.accounts.find((x) => x.key === k);
  manifest.pumpswap[role] = { address: k, exists: !a.missing };
  if (!a.missing) write(join(OUT, 'accounts'), a);
}

// Each program's build, from its program-data account (after the loader's 45-byte header).
for (const program of [PUMPSWAP, PUMP_FEES, AMM_V4]) {
  const p = (await read([program])).accounts[0];
  const programData = key(p.data, 4);
  const pd = (await read([programData])).accounts[0];
  const elf = pd.data.subarray(45);
  // The ELF ends with its section headers; past them is the account's spare room.
  const end = Number(elf.readBigUInt64LE(0x28)) + elf.readUInt16LE(0x3a) * elf.readUInt16LE(0x3c);
  const so = elf.subarray(0, end);
  writeFileSync(join(OUT, 'programs', `${program}.so`), so);
  manifest.programs[program] = { program_data: programData, deployed_slot: Number(pd.data.readBigUInt64LE(4)), bytes: so.length, sha256: createHash('sha256').update(so).digest('hex') };
}
writeFileSync(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify(manifest, null, 2));
