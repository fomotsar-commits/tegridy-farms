// The hourly recorder's chain reads (scripts/reward-funds-record.mjs): who holds what in
// every staking pool, standard pool and range pool this hour, and each pool's protocol-fee
// counters. Reads only; keyless endpoints; no npm packages (the job runs no third-party code
// next to the service key), so every account is decoded here by hand from the programs' own
// layouts, and reward-funds-chain.test.mjs holds each decoder against a real account.
import { base58, unbase58 } from "./venue-volume-chain.mjs";
import {
  CP_SWAP_PROGRAM,
  LADDER_POOLS,
  LADDER_PROGRAM,
  RANGE_PROGRAM,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
} from "../../src/lib/rewardFunds/constants.js";

const hexOf = (b, o, n) => Buffer.from(b.subarray(o, o + n)).toString("hex");
const keyAt = (b, o) => base58(b.subarray(o, o + 32));
const u128At = (b, o) => b.readBigUInt64LE(o) + (b.readBigUInt64LE(o + 8) << 64n);

// Anchor tags (first 8 bytes of sha256 "account:<Name>"), held against sha256 by the test.
export const TAGS = Object.freeze({
  ladderPosition: "aabc8fe47a40f7d0", // account:Position
  ladderPool: "f19a6d0411b16dbc", // account:Pool
  poolState: "f7ede3f5d7c3de46", // account:PoolState (both pool programs)
  cpAmmConfig: "daf42168cbcb2b6f", // account:AmmConfig (both pool programs)
  rangePosition: "466f967ee60f1975", // account:PersonalPositionState
});

// ── The staking pools (bayla-ladder state.rs, Borsh) ──────────────────────────────────────
// Position: tag 8 | bump 1 | pool 32 @9 | owner 32 @41 | nonce 4 @73 | amount 8 @77 |
// weight 16 @85 | lock_end 8 @101 | … 205 bytes. `weight` (amount × boost, frozen at stake
// time) is exactly what the ladder pays rewards on.
export const LADDER_POSITION_SIZE = 205;
export function decodeLadderPosition(data) {
  const b = Buffer.from(data);
  if (b.length !== LADDER_POSITION_SIZE) throw new Error(`a position is ${LADDER_POSITION_SIZE} bytes, not ${b.length}`);
  if (hexOf(b, 0, 8) !== TAGS.ladderPosition) throw new Error("not a staking position");
  return { pool: keyAt(b, 9), owner: keyAt(b, 41), amount: b.readBigUInt64LE(77), weight: u128At(b, 85) };
}

// ── Standard pools (cp-swap states/pool.rs, packed) ──────────────────────────────────────
// amm_config @8 | vaults @72 @104 | lp_mint @136 | mints @168 @200 | decimals @331 @332 |
// lp_supply @333 | protocol_fees_token_0 @341, _1 @349 | 637 bytes.
export const CP_POOL_SIZE = 637;
export function decodeCpPool(address, data) {
  const b = Buffer.from(data);
  if (b.length !== CP_POOL_SIZE) throw new Error(`pool ${address} is ${b.length} bytes, not ${CP_POOL_SIZE}`);
  if (hexOf(b, 0, 8) !== TAGS.poolState) throw new Error(`account ${address} has no pool tag`);
  return {
    address,
    ammConfig: keyAt(b, 8),
    lpMint: keyAt(b, 136),
    mints: [keyAt(b, 168), keyAt(b, 200)],
    decimals: [b[331], b[332]],
    lpSupply: b.readBigUInt64LE(333),
    protocolFees: [b.readBigUInt64LE(341), b.readBigUInt64LE(349)],
  };
}
// cp-swap AmmConfig (Borsh): bump @8 | disable @9 | index u16 @10 | trade u64 @12 |
// protocol u64 @20 | fund u64 @28. Rates are millionths of the trade fee.
export function decodeCpConfig(address, data) {
  const b = Buffer.from(data);
  if (hexOf(b, 0, 8) !== TAGS.cpAmmConfig) throw new Error(`account ${address} is not a pool fee config`);
  return { protocol: b.readBigUInt64LE(20), fund: b.readBigUInt64LE(28) };
}

// ── Range pools (tegridy-clmm states/pool.rs, packed) ────────────────────────────────────
// amm_config @9 | mints @73 @105 | decimals @233 @234 | tick_current i32 @269 |
// protocol_fees_token_0 @309, _1 @317 | 1544 bytes.
export const RANGE_POOL_SIZE = 1544;
export function decodeRangePool(address, data) {
  const b = Buffer.from(data);
  if (b.length !== RANGE_POOL_SIZE) throw new Error(`range pool ${address} is ${b.length} bytes, not ${RANGE_POOL_SIZE}`);
  if (hexOf(b, 0, 8) !== TAGS.poolState) throw new Error(`account ${address} has no pool tag`);
  return {
    address,
    ammConfig: keyAt(b, 9),
    mints: [keyAt(b, 73), keyAt(b, 105)],
    decimals: [b[233], b[234]],
    tickCurrent: b.readInt32LE(269),
    protocolFees: [b.readBigUInt64LE(309), b.readBigUInt64LE(317)],
  };
}
// Range AmmConfig (Borsh): bump @8 | index u16 @9 | owner @11 | protocol u32 @43 |
// trade u32 @47 | tick_spacing u16 @51 | fund u32 @53.
export function decodeRangeConfig(address, data) {
  const b = Buffer.from(data);
  if (hexOf(b, 0, 8) !== TAGS.cpAmmConfig) throw new Error(`account ${address} is not a range fee config`);
  return { protocol: BigInt(b.readUInt32LE(43)), fund: BigInt(b.readUInt32LE(53)) };
}
// PersonalPositionState: bump @8 | nft_mint @9 | pool_id @41 | tick_lower i32 @73 |
// tick_upper i32 @77 | liquidity u128 @81 | 281 bytes. Its owner is whoever holds the NFT.
export const RANGE_POSITION_SIZE = 281;
export function decodeRangePosition(data) {
  const b = Buffer.from(data);
  if (b.length !== RANGE_POSITION_SIZE) throw new Error(`a range position is ${RANGE_POSITION_SIZE} bytes, not ${b.length}`);
  if (hexOf(b, 0, 8) !== TAGS.rangePosition) throw new Error("not a range position");
  return { nftMint: keyAt(b, 9), pool: keyAt(b, 41), tickLower: b.readInt32LE(73), tickUpper: b.readInt32LE(77), liquidity: u128At(b, 81) };
}
/** Earning fees right now: the pool's tick inside [lower, upper). */
export const inRange = (p, tick) => p.liquidity > 0n && p.tickLower <= tick && tick < p.tickUpper;

// ── Reads ─────────────────────────────────────────────────────────────────────────────────
const add = (holders, owner, v) => {
  if (v > 0n) holders[owner] = ((holders[owner] ? BigInt(holders[owner]) : 0n) + v).toString();
};
const b64 = (a) => Buffer.from(a.account.data[0], "base64");

/** Every staking position, as { pool → { owner → weight } }, for the known pools only (LADDER_POOLS). */
export async function readLadder(call) {
  const accounts = await call("getProgramAccounts", [
    LADDER_PROGRAM,
    {
      encoding: "base64",
      commitment: "finalized",
      filters: [{ dataSize: LADDER_POSITION_SIZE }, { memcmp: { offset: 0, bytes: base58(Buffer.from(TAGS.ladderPosition, "hex")) } }],
    },
  ]);
  const known = new Set(LADDER_POOLS.map((l) => l.pool));
  const out = Object.fromEntries(LADDER_POOLS.map((l) => [l.pool, {}]));
  for (const a of accounts) {
    const p = decodeLadderPosition(b64(a));
    if (known.has(p.pool)) add(out[p.pool], p.owner, p.weight);
  }
  return out;
}

/** Holders of one classic-SPL mint: { owner → amount }. */
export async function readHolders(call, mint) {
  const accounts = await call("getProgramAccounts", [
    TOKEN_PROGRAM,
    {
      encoding: "base64",
      commitment: "finalized",
      dataSlice: { offset: 32, length: 40 },
      filters: [{ dataSize: 165 }, { memcmp: { offset: 0, bytes: mint } }],
    },
  ]);
  const holders = {};
  for (const a of accounts) {
    const b = b64(a);
    if (b.length !== 40) throw new Error(`a token account slice of ${b.length} bytes for ${mint}`);
    add(holders, keyAt(b, 0), b.readBigUInt64LE(32));
  }
  return holders;
}

async function configs(call, addresses, decode) {
  const list = [...new Set(addresses)];
  const out = new Map();
  for (let i = 0; i < list.length; i += 100) {
    const chunk = list.slice(i, i + 100);
    const res = await call("getMultipleAccounts", [chunk, { encoding: "base64", commitment: "finalized" }]);
    res.value.forEach((v, j) => {
      if (!v) throw new Error(`fee config ${chunk[j]} did not come back`);
      out.set(chunk[j], decode(chunk[j], Buffer.from(v.data[0], "base64")));
    });
  }
  return out;
}

/** Every standard pool, its LP holders and its fee counters. */
export async function readStandardPools(call) {
  const accounts = await call("getProgramAccounts", [CP_SWAP_PROGRAM, { encoding: "base64", commitment: "finalized", filters: [{ dataSize: CP_POOL_SIZE }] }]);
  const pools = [];
  for (const a of accounts) {
    const b = b64(a);
    if (hexOf(b, 0, 8) !== TAGS.poolState) continue;
    pools.push(decodeCpPool(a.pubkey, b));
  }
  const rates = await configs(call, pools.map((p) => p.ammConfig), decodeCpConfig);
  const out = [];
  for (const p of pools) out.push({ ...p, rates: rates.get(p.ammConfig), holders: await readHolders(call, p.lpMint) });
  return out;
}

/** Which token program owns each mint: { mint → program }. */
async function mintPrograms(call, mints) {
  const list = [...new Set(mints)];
  const out = {};
  for (let i = 0; i < list.length; i += 100) {
    const chunk = list.slice(i, i + 100);
    const res = await call("getMultipleAccounts", [chunk, { encoding: "base64", commitment: "finalized", dataSlice: { offset: 0, length: 0 } }]);
    res.value.forEach((v, j) => {
      if (v) out[chunk[j]] = v.owner;
    });
  }
  return out;
}

/** Who holds a position NFT (amount 1) on either token program, or null. */
async function nftHolder(call, mint, program) {
  if (program !== TOKEN_PROGRAM && program !== TOKEN_2022_PROGRAM) return null;
  const filters = [{ memcmp: { offset: 0, bytes: mint } }];
  if (program === TOKEN_PROGRAM) filters.unshift({ dataSize: 165 });
  const accounts = await call("getProgramAccounts", [program, { encoding: "base64", commitment: "finalized", dataSlice: { offset: 32, length: 40 }, filters }]);
  for (const a of accounts) {
    const b = b64(a);
    if (b.length === 40 && b.readBigUInt64LE(32) === 1n) return keyAt(b, 0);
  }
  return null;
}

/** Every range pool, the in-range liquidity of each holder, and its fee counters. */
export async function readRangePools(call) {
  const accounts = await call("getProgramAccounts", [RANGE_PROGRAM, { encoding: "base64", commitment: "finalized", filters: [{ dataSize: RANGE_POOL_SIZE }] }]);
  const pools = accounts.filter((a) => hexOf(b64(a), 0, 8) === TAGS.poolState).map((a) => decodeRangePool(a.pubkey, b64(a)));
  const rates = await configs(call, pools.map((p) => p.ammConfig), decodeRangeConfig);
  const out = [];
  for (const p of pools) {
    const positions = await call("getProgramAccounts", [
      RANGE_PROGRAM,
      { encoding: "base64", commitment: "finalized", filters: [{ dataSize: RANGE_POSITION_SIZE }, { memcmp: { offset: 41, bytes: p.address } }] },
    ]);
    const live = positions.map((a) => decodeRangePosition(b64(a))).filter((pos) => pos.pool === p.address && inRange(pos, p.tickCurrent));
    const programs = await mintPrograms(call, live.map((pos) => pos.nftMint));
    const holders = {};
    for (const pos of live) {
      const owner = await nftHolder(call, pos.nftMint, programs[pos.nftMint]);
      if (owner) add(holders, owner, pos.liquidity);
    }
    out.push({ ...p, rates: rates.get(p.ammConfig), holders });
  }
  return out;
}

/** The hour a run belongs to: now, floored to the hour, as ISO. */
export const hourOf = (ms) => new Date(Math.floor(ms / 3_600_000) * 3_600_000).toISOString();

/** This hour's rows, one per pool (reward_fund_snapshots, migration 034). */
export async function readHour(call, nowMs = Date.now()) {
  const hour = hourOf(nowMs);
  const [ladder, standard, range] = [await readLadder(call), await readStandardPools(call), await readRangePools(call)];
  const rows = LADDER_POOLS.map((l) => ({ hour, kind: "ladder", pool: l.pool, mints: [l.mint], holders: ladder[l.pool], fees: null, rates: null, decimals: [l.decimals] }));
  for (const [kind, list] of [["cpswap", standard], ["range", range]]) {
    for (const p of list) {
      rows.push({
        hour,
        kind,
        pool: p.address,
        mints: p.mints,
        holders: p.holders,
        fees: p.protocolFees.map(String),
        rates: { protocol: p.rates.protocol.toString(), fund: p.rates.fund.toString() },
        decimals: p.decimals,
      });
    }
  }
  return rows;
}

export { unbase58 };
