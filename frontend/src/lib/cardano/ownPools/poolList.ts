// Every pool in the venue's own factory, for the pools page's list. The factory keeps its pools as a
// linked chain of LP names (chainReads.ts readFactoryEntries); each name is then read for its pool
// (poolOfLp) and that pool's coin for its ticker. A chain with a gap is said as not read: a list with
// a pool missing would say there is none.

import type { Csl } from '../csl';
import { readTokenInfo, type Read, type TokenInfo } from '../chain';
import type { PoolState } from '../minswapV2';
import type { OwnPools } from './deployment';
import { readFactoryEntries, type FactoryEntry } from './chainReads';
import { poolOfLp } from './positions';
import { isAdaPool } from './pour';

/** How many pools one look lists: each costs two reads of the few a visitor has a minute, which the form needs too. */
export const LISTED = 12;
const AT_ONCE = 4;

const isLpName = (name: string) => /^[0-9a-f]{64}$/.test(name);

/** The LP names of every pool the factory holds, in its order; null when its chain is not whole. */
export function lpNamesOf(entries: readonly Pick<FactoryEntry, 'head' | 'tail'>[]): string[] | null {
  const byHead = new Map(entries.map((e) => [e.head, e.tail]));
  const starts = entries.filter((e) => !isLpName(e.head));
  if (byHead.size !== entries.length || starts.length !== 1) return null;
  const names: string[] = [];
  let at = starts[0]!.tail;
  while (isLpName(at)) {
    const next = byHead.get(at);
    if (next === undefined || names.length >= entries.length) return null;
    names.push(at);
    at = next;
  }
  return names.length === entries.length - 1 ? names : null;
}

/** One pool of the list. `pool` null: its read did not land. `info`: its coin, as the chain knows it. */
export interface ListedPool {
  lpName: string;
  pool: PoolState | null;
  info: Read<TokenInfo | null> | null;
}

export interface PoolListRead {
  pools: ListedPool[];
  /** Past what one look lists. */
  more: number;
  /** Pools of two coins with no ADA: this page cannot add to them. */
  withoutAda: number;
}

async function readListed(csl: Csl, dep: OwnPools, lpName: string, signal?: AbortSignal): Promise<ListedPool> {
  const p = await poolOfLp(csl, dep, lpName, signal);
  if (p.status !== 'ok' || !p.data) return { lpName, pool: null, info: null };
  return { lpName, pool: p.data, info: isAdaPool(p.data) ? await readTokenInfo(p.data.assetB.policyId, p.data.assetB.assetName, signal) : null };
}

export async function readPoolList(csl: Csl, dep: OwnPools, signal?: AbortSignal): Promise<Read<PoolListRead>> {
  const entries = await readFactoryEntries(csl, dep, signal);
  if (entries.status !== 'ok') return entries;
  const names = lpNamesOf(entries.data);
  if (!names) return { status: 'unread', reason: 'the pool list was not whole' };
  const listed = names.slice(0, LISTED);
  const read: ListedPool[] = [];
  for (let i = 0; i < listed.length; i += AT_ONCE) read.push(...(await Promise.all(listed.slice(i, i + AT_ONCE).map((n) => readListed(csl, dep, n, signal)))));
  const pools = read.filter((p) => !p.pool || isAdaPool(p.pool));
  return { status: 'ok', data: { pools, more: names.length - listed.length, withoutAda: read.length - pools.length } };
}
