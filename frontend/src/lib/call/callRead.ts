import { PublicKey, type Connection } from '@solana/web3.js';
import { getAssociatedTokenAddressSync } from '@solana/spl-token';
import { isCallSignature } from './callKey';

/**
 * THE CALL's reads, all from the chain (the island's answer forty §2): the one buy a call is, by its
 * signature (who, which coin, when); the caller's balance of that coin now; the day they sold; and the
 * buys through the call, which the chain lists under the call's key. No database. A read that failed is
 * said as unread (null), never as nothing held or nobody answered.
 */

const SOL = 'So11111111111111111111111111111111111111112';
/** What a buy may spend besides SOL: wrapped SOL and the two dollar coins. */
const PAY_MINTS: ReadonlySet<string> = new Set([SOL, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']);
/** The newest buys through a call that are read one by one; past them the row says there are more. */
export const ANSWERS_READ = 25;
const READS_AT_ONCE = 3;

type Tx = NonNullable<Awaited<ReturnType<Connection['getTransaction']>>>;
type TokenBalance = { accountIndex: number; mint: string; owner?: string; programId?: string; uiTokenAmount: { amount: string; decimals: number } };
type Meta = { err: unknown; fee: number; preBalances: number[]; postBalances: number[]; preTokenBalances?: TokenBalance[] | null; postTokenBalances?: TokenBalance[] | null; loadedAddresses?: { writable: unknown[]; readonly: unknown[] } | null };

export interface CallBuy {
  signature: string;
  /** The buy's signer and fee payer. */
  caller: string;
  mint: string;
  /** When the chain took it, unix seconds; null when the node gave no time. */
  at: number | null;
  /** What the caller received, in the coin's base units. */
  bought: bigint;
  decimals: number;
  /** The SOL it cost, in lamports, the network fee and any new account's rent left out; null for a buy paid in a dollar coin. */
  paid: bigint | null;
  /** The caller's account that received the coin. */
  account: string | null;
  /** The coin's token program, as the node named it; null when it did not. */
  tokenProgram: string | null;
}

export type CallBuyRead = { kind: 'buy'; buy: CallBuy } | { kind: 'not-a-buy' } | { kind: 'not-found' } | { kind: 'unread' };

const str = (k: unknown): string => (typeof k === 'string' ? k : (k as { toBase58(): string }).toBase58());

/** Every account the transaction names, as the node orders them: its own keys, then the tables' writable, then read-only. */
function accountsOf(tx: Tx): string[] {
  const meta = tx.meta as Meta | null;
  const loaded = meta?.loadedAddresses;
  return [...tx.transaction.message.staticAccountKeys.map(str), ...(loaded?.writable ?? []).map(str), ...(loaded?.readonly ?? []).map(str)];
}

/** What an owner's accounts of each mint gained (negative: spent). */
function deltas(meta: Meta, owner: string): Map<string, bigint> {
  const out = new Map<string, bigint>();
  const add = (list: readonly TokenBalance[] | null | undefined, sign: 1n | -1n) => {
    for (const b of list ?? []) if (b.owner === owner) out.set(b.mint, (out.get(b.mint) ?? 0n) + sign * BigInt(b.uiTokenAmount.amount));
  };
  add(meta.postTokenBalances, 1n);
  add(meta.preTokenBalances, -1n);
  return out;
}

const read = (rpc: Pick<Connection, 'getTransaction'>, signature: string) =>
  rpc.getTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });

/**
 * The buy a call is. A buy: the signer gained exactly one coin and spent nothing but SOL or a dollar coin.
 * A sale, an add of liquidity, or a failed transaction is no call.
 */
export async function readCallBuy(rpc: Pick<Connection, 'getTransaction'>, signature: string, waitsMs: readonly number[] = [1_000, 2_500]): Promise<CallBuyRead> {
  if (!isCallSignature(signature)) return { kind: 'not-found' };
  // A refused read, or a node that has not indexed a just-shared buy, is asked again before anything is said.
  let tx: Tx | null = null;
  let refused: boolean;
  for (let i = 0; ; i++) {
    try {
      tx = await read(rpc, signature);
      refused = false;
    } catch {
      refused = true;
    }
    const wait = waitsMs[i];
    if (tx || wait === undefined) break;
    await new Promise((r) => setTimeout(r, wait));
  }
  if (refused) return { kind: 'unread' };
  if (!tx) return { kind: 'not-found' };
  const meta = tx.meta as Meta | null;
  if (!meta || meta.err) return { kind: 'not-a-buy' };
  const keys = accountsOf(tx);
  const caller = keys[0];
  if (!caller) return { kind: 'not-a-buy' };
  const d = deltas(meta, caller);
  const gained = [...d].filter(([mint, n]) => n > 0n && mint !== SOL);
  const spentOther = [...d].some(([mint, n]) => n < 0n && !PAY_MINTS.has(mint));
  const coin = gained[0];
  if (gained.length !== 1 || !coin || spentOther) return { kind: 'not-a-buy' };
  const [mint, bought] = coin;
  const post = (meta.postTokenBalances ?? []).find((b) => b.owner === caller && b.mint === mint);
  // The SOL that left the signer, less the network fee and the rent of any account opened for them here.
  const pre = (meta.preTokenBalances ?? []).map((b) => b.accountIndex);
  const rent = (meta.postTokenBalances ?? [])
    .filter((b) => b.owner === caller && !pre.includes(b.accountIndex) && meta.preBalances[b.accountIndex] === 0)
    .reduce((s, b) => s + BigInt(meta.postBalances[b.accountIndex] ?? 0), 0n);
  const lamports = BigInt(meta.preBalances[0] ?? 0) - BigInt(meta.postBalances[0] ?? 0) - BigInt(meta.fee) - rent - (d.get(SOL) ?? 0n);
  const dollars = [...d].some(([m, n]) => n < 0n && m !== SOL);
  if (lamports <= 0n && !dollars) return { kind: 'not-a-buy' };
  return {
    kind: 'buy',
    buy: {
      signature,
      caller,
      mint,
      at: tx.blockTime ?? null,
      bought,
      decimals: post?.uiTokenAmount.decimals ?? 0,
      paid: dollars || lamports <= 0n ? null : lamports,
      account: post ? keys[post.accountIndex] ?? null : null,
      tokenProgram: post?.programId ?? null,
    },
  };
}

/** A token account's balance: its u64 at byte 64 (both token programs); null when the data is too short. */
function amountIn(data: Uint8Array | null | undefined): bigint | null {
  if (!data || data.length < 72) return null;
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(64, true);
}

/** What `owner` holds of `mint` now, every account summed: one read. Null when it could not be read. */
export async function readBalance(rpc: Pick<Connection, 'getTokenAccountsByOwner'>, owner: string, mint: string): Promise<bigint | null> {
  try {
    const r = await rpc.getTokenAccountsByOwner(new PublicKey(owner), { mint: new PublicKey(mint) }, 'confirmed');
    let sum = 0n;
    for (const a of r.value) {
      const n = amountIn(a.account.data);
      if (n === null) return null;
      sum += n;
    }
    return sum;
  } catch {
    return null;
  }
}

/** The last time an account moved: for a caller who holds none now, the day they sold. Null when unread. */
export async function readSoldAt(rpc: Pick<Connection, 'getSignaturesForAddress'>, account: string): Promise<number | null> {
  try {
    const [last] = await rpc.getSignaturesForAddress(new PublicKey(account), { limit: 1 }, 'confirmed');
    return last?.blockTime ?? null;
  } catch {
    return null;
  }
}

export interface CallAnswers {
  /** Wallets that bought through the call, each once. */
  bought: number;
  /** How many of them hold the coin now; null when their balances could not be read. */
  holding: number | null;
  /** What the caller was paid by them, in lamports. */
  paid: bigint;
  /** The chain lists more buys through the call than were read. */
  more: boolean;
}

async function inTurn<T, R>(items: readonly T[], f: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await f(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(READS_AT_ONCE, items.length) }, worker));
  return out;
}

/**
 * The buys through a call, newest first, each read and checked: the signer bought the called coin and
 * paid the caller, the call's key on it. Anything else under the key (a payment alone, another coin, the
 * caller's own) is not counted, so the count cannot be padded for the price of a transfer. Null when a
 * read failed.
 */
export async function readAnswers(
  rpc: Pick<Connection, 'getSignaturesForAddress' | 'getTransaction' | 'getMultipleAccountsInfo'>,
  o: { reference: string; caller: string; mint: string; tokenProgram: string | null },
): Promise<CallAnswers | null> {
  let txs: (Tx | null)[];
  let listed: number;
  try {
    const sigs = (await rpc.getSignaturesForAddress(new PublicKey(o.reference), { limit: 100 }, 'confirmed')).filter((s) => s.err === null);
    listed = sigs.length;
    txs = await inTurn(sigs.slice(0, ANSWERS_READ), (s) => read(rpc, s.signature));
  } catch {
    return null;
  }
  const buyers = new Set<string>();
  let paid = 0n;
  for (const tx of txs) {
    const meta = tx?.meta as Meta | null | undefined;
    if (!tx || !meta || meta.err) continue;
    const keys = accountsOf(tx);
    const buyer = keys[0];
    const at = keys.indexOf(o.caller);
    if (!buyer || buyer === o.caller || at < 0 || !keys.includes(o.reference)) continue;
    const cut = BigInt(meta.postBalances[at] ?? 0) - BigInt(meta.preBalances[at] ?? 0);
    if (cut <= 0n || (deltas(meta, buyer).get(o.mint) ?? 0n) <= 0n) continue;
    buyers.add(buyer);
    paid += cut;
  }
  let holding: number | null = null;
  if (o.tokenProgram && buyers.size > 0) {
    try {
      const program = new PublicKey(o.tokenProgram);
      const mint = new PublicKey(o.mint);
      const accounts = await rpc.getMultipleAccountsInfo([...buyers].map((b) => getAssociatedTokenAddressSync(mint, new PublicKey(b), true, program)), 'confirmed');
      holding = accounts.filter((a) => (amountIn(a?.data) ?? 0n) > 0n).length;
    } catch {
      holding = null;
    }
  } else if (buyers.size === 0) {
    holding = 0;
  }
  return { bought: buyers.size, holding, paid, more: listed > ANSWERS_READ };
}
