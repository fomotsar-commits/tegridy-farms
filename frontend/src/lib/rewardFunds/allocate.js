// Who gets what from a fund each month (owner decisions 2026-12-09). Pure: the list builder
// (scripts/reward-funds-build.mjs) reads the chain and the records, then calls these.
//
// Share × hours: every hourly record counts each holder's weight for one hour, so a wallet
// that parks a big deposit for an hour earns an hour's share and nothing more.
//
// Staker fund (rule 5): a coin with its own staking pool goes to that pool's stakers, every
//   other coin to BAYLA stakers; within a pool, boosted weight × hours.
// LP fund (rule 4): a coin goes to our pools that trade it, split between them by the LP
//   fees each earned that month; a coin no pool of ours trades goes to every pool the same
//   way; within a pool, pool share (LP tokens, or in-range liquidity) × hours.
//   A pool's own coin is not listed: it goes into that pool's rewards (owner, 2026-12-18), so
//   the pool pays it per second like any reload. Only BAYLA stakers are paid by claim list.
// Token-2022 coins: Jito's program cannot pay them, so one with no pool of its own waits in its
//   fund.
// Rounding is always down. What rounding leaves behind stays in the fund for next month.
//
// No imports beyond ./constants.js, so the site can show the same rules the builder applies.
import { DEFAULT_LADDER_POOL, LADDER_POOLS, NATIVE_MINT, TOKEN_2022_PROGRAM, USDC_MINT, USDT_MINT } from './constants.js';

const FEE_DENOMINATOR = 1_000_000n;

/**
 * Sum the hourly records into share × hours per pool.
 * rows: [{ hour, kind: 'ladder'|'cpswap'|'range', pool, mints, holders: { owner: weight } }]
 * A (pool, hour) recorded twice counts once. `canClaim(owner)` drops holders who could never
 * sign a claim (program accounts); their share goes to everyone else in the pool.
 */
export function shareHours(rows, canClaim = () => true) {
  const pools = new Map();
  const seen = new Set();
  for (const r of rows) {
    const key = `${r.pool}|${r.hour}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let p = pools.get(r.pool);
    if (!p) {
      p = { pool: r.pool, kind: r.kind, mints: [...r.mints], total: 0n, byOwner: new Map(), hours: 0 };
      pools.set(r.pool, p);
    }
    p.hours += 1;
    for (const [owner, w] of Object.entries(r.holders ?? {})) {
      const weight = BigInt(w);
      if (weight <= 0n || !canClaim(owner)) continue;
      p.byOwner.set(owner, (p.byOwner.get(owner) ?? 0n) + weight);
      p.total += weight;
    }
  }
  return pools;
}

/**
 * Each standard or range pool's LP fees over the records, in dollars at `prices` (mint → $),
 * read from the program's own protocol-fee counters: LP fee = protocol fee × (1e6 − protocol
 * rate − fund rate) / protocol rate. A counter that went down was collected: the new value is
 * what built up since. A side with no price counts nothing.
 * rows also carry: fees: [protocolFees0, protocolFees1], rates: { protocol, fund }, decimals: [d0, d1]
 */
export function lpFeesUsd(rows, prices) {
  const byPool = new Map();
  for (const r of rows) {
    if (r.kind !== 'cpswap' && r.kind !== 'range') continue;
    if (!byPool.has(r.pool)) byPool.set(r.pool, []);
    byPool.get(r.pool).push(r);
  }
  const out = new Map();
  for (const [pool, list] of byPool) {
    list.sort((a, b) => Date.parse(a.hour) - Date.parse(b.hour));
    const grown = [0n, 0n];
    for (let i = 1; i < list.length; i++) {
      for (const s of [0, 1]) {
        const before = BigInt(list[i - 1].fees[s]);
        const now = BigInt(list[i].fees[s]);
        grown[s] += now >= before ? now - before : now;
      }
    }
    const last = list[list.length - 1];
    const protocol = BigInt(last.rates.protocol);
    const lpShare = FEE_DENOMINATOR - protocol - BigInt(last.rates.fund);
    let usd = 0;
    if (protocol > 0n && lpShare > 0n) {
      for (const s of [0, 1]) {
        const price = prices[last.mints[s]];
        if (!(price > 0)) continue;
        const lpRaw = (grown[s] * lpShare) / protocol;
        usd += (Number(lpRaw) / 10 ** last.decimals[s]) * price;
      }
    }
    out.set(pool, usd);
  }
  return out;
}

/** The coins either fund will pay: SOL, USDC, USDT, and every coin a pool of ours stakes or trades. */
export function recognisedMints(pools) {
  const set = new Set([NATIVE_MINT, USDC_MINT, USDT_MINT, ...LADDER_POOLS.map((l) => l.mint)]);
  for (const p of pools.values()) for (const m of p.mints) set.add(m);
  return set;
}

/** Split `raw` by `weights` (Map key → bigint), rounding down; keys of weight 0 get nothing. */
export function splitByWeight(raw, weights) {
  let total = 0n;
  for (const w of weights.values()) total += w;
  const out = new Map();
  if (total <= 0n) return out;
  for (const [k, w] of weights) {
    const part = (raw * w) / total;
    if (part > 0n) out.set(k, part);
  }
  return out;
}

const addInto = (into, from) => {
  for (const [k, v] of from) into.set(k, (into.get(k) ?? 0n) + v);
};

/**
 * One fund's month. coins: [{ mint, raw (bigint, what is free to pay), tokenProgram }].
 * Returns one line per coin: { mint, raw, route, why?, toPools: Map(pool → raw), toWallets: Map(wallet → raw) }.
 *   route 'claim'  paid by a claim list (toWallets)
 *   route 'ladder' into the coin's own staking pool's rewards (every pool in LADDER_POOLS)
 *   route 'wait'   stays in the fund (why says why)
 */
export function allocateFund({ fund, coins, pools, feesUsd = new Map() }) {
  if (fund !== 'stakers' && fund !== 'lps') throw new Error(`no fund called ${fund}`);
  const recognised = recognisedMints(pools);
  const lines = [];
  for (const coin of coins) {
    const raw = BigInt(coin.raw);
    const line = { mint: coin.mint, raw, route: 'wait', why: null, toPools: new Map(), toWallets: new Map() };
    lines.push(line);
    if (raw <= 0n) {
      line.why = 'nothing to pay';
      continue;
    }
    if (!recognised.has(coin.mint)) {
      line.why = 'not a coin our pools trade';
      continue;
    }
    const token2022 = coin.tokenProgram === TOKEN_2022_PROGRAM;
    if (fund === 'stakers') {
      const own = LADDER_POOLS.find((l) => l.mint === coin.mint);
      if (own) {
        line.route = 'ladder';
        line.toPools.set(own.pool, raw);
        continue;
      }
      if (token2022) {
        line.why = 'a Token-2022 coin: no claim program pays it yet';
        continue;
      }
      const target = DEFAULT_LADDER_POOL;
      const p = pools.get(target);
      if (!p || p.total <= 0n) {
        line.why = 'nobody staked in its pool this month';
        continue;
      }
      line.route = 'claim';
      line.toPools.set(target, raw);
      line.toWallets = splitByWeight(raw, p.byOwner);
      continue;
    }
    // LP fund.
    if (token2022) {
      line.why = 'a Token-2022 coin: no claim program pays it yet';
      continue;
    }
    const lpPools = [...pools.values()].filter((p) => (p.kind === 'cpswap' || p.kind === 'range') && p.total > 0n);
    const trading = lpPools.filter((p) => p.mints.includes(coin.mint));
    const targets = trading.length ? trading : lpPools;
    if (!targets.length) {
      line.why = 'no pool had LPs this month';
      continue;
    }
    // Pool weights: LP fees in millionths of a dollar; with no fees at all, equal.
    const weights = new Map(targets.map((p) => [p.pool, BigInt(Math.floor((feesUsd.get(p.pool) ?? 0) * 1e6))]));
    let any = 0n;
    for (const w of weights.values()) any += w;
    if (any === 0n) for (const p of targets) weights.set(p.pool, 1n);
    line.route = 'claim';
    line.toPools = splitByWeight(raw, weights);
    for (const [pool, share] of line.toPools) addInto(line.toWallets, splitByWeight(share, pools.get(pool).byOwner));
  }
  return lines;
}

/**
 * What is free to pay of one coin: the fund's balance less what earlier months set aside for
 * wallets still under the minimum. A balance below what is set aside means coins left the fund
 * some other way: refused, never guessed.
 */
export function freeToPay(balance, carried) {
  const b = BigInt(balance);
  let set = 0n;
  for (const v of Object.values(carried ?? {})) set += BigInt(v);
  if (b < set) throw new Error(`the fund holds ${b} but ${set} is set aside for earlier months`);
  return b - set;
}

/**
 * Add last month's set-aside amounts to this month's, and decide who is paid now: a wallet
 * whose total is worth at least `minUsd` (at `price` dollars a whole coin) is listed; the rest
 * is set aside again. A coin with no price pays every wallet.
 * Returns { pay: [{ claimant, amount }], carry: { wallet: raw string } }.
 */
export function settle(toWallets, carried, { price, decimals, minUsd }) {
  const total = new Map();
  for (const [w, v] of Object.entries(carried ?? {})) total.set(w, BigInt(v));
  addInto(total, toWallets);
  const pay = [];
  const carry = {};
  for (const [claimant, amount] of [...total].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (amount <= 0n) continue;
    const usd = price > 0 ? (Number(amount) / 10 ** decimals) * price : Infinity;
    if (usd >= minUsd) pay.push({ claimant, amount });
    else carry[claimant] = amount.toString();
  }
  return { pay, carry };
}
