// The list of every pool: the factory's own chain of LP names, and a list that is not whole said as not read, never as fewer pools.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Csl } from '../csl';
import { composeAddress } from '../address';
import { testCsl } from '../testkit.fixture';
import { readOwnPoolsDeployment, type OwnPools } from './deployment';
import { LISTED, lpNamesOf, readPoolList } from './poolList';
import { factoryDatumHex } from './openPoolTx';
import { TEST_RECORD, WORLD } from './testWorld.fixture';

let csl: Csl;
let dep: OwnPools;
beforeAll(async () => {
  csl = await testCsl();
  const r = readOwnPoolsDeployment(TEST_RECORD);
  if (r.kind !== 'deployed') throw new Error('test record refused');
  dep = r.pools;
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const name = (i: number) => i.toString(16).padStart(2, '0').repeat(32);
/** The factory's first head and last tail, as it is created on chain (cardano/batcher/src/deploy.ts). */
const FIRST = '00';
const LAST = `${'ff'.repeat(32)}00`;
const chain = (names: string[]) => [FIRST, ...names].map((head, i) => ({ head, tail: names[i] ?? LAST }));

describe('lpNamesOf', () => {
  it('follows the chain from its first entry to its last, in whatever order it was read', () => {
    const names = [name(1), name(2), name(3)];
    expect(lpNamesOf([...chain(names)].reverse())).toEqual(names);
    expect(lpNamesOf(chain([]))).toEqual([]);
  });
  it('is null when an entry is missing, twice, or the chain has no start', () => {
    const whole = chain([name(1), name(2), name(3)]);
    for (let i = 0; i < whole.length; i++) expect(lpNamesOf(whole.filter((_, at) => at !== i))).toBeNull();
    expect(lpNamesOf([...whole, whole[1]!])).toBeNull();
    expect(lpNamesOf([])).toBeNull();
  });
  it('is null for an entry the chain never reaches', () => {
    expect(lpNamesOf([...chain([name(1)]), { head: name(8), tail: name(9) }])).toBeNull();
  });
});

function poolRow() {
  const out = csl.TransactionOutput.from_hex(WORLD.pool.outputHex);
  const ma = out.amount().multiasset()!;
  const assets = [];
  for (let i = 0; i < ma.keys().len(); i++) {
    const p = ma.keys().get(i);
    const a = ma.get(p)!;
    for (let j = 0; j < a.keys().len(); j++) assets.push({ policy_id: p.to_hex(), asset_name: Buffer.from(a.keys().get(j).name()).toString('hex'), quantity: a.get(a.keys().get(j))!.to_str() });
  }
  return { tx_hash: WORLD.pool.txHash, tx_index: 0, address: WORLD.pool.addressBech32, value: out.amount().coin().to_str(), asset_list: assets, inline_datum: { bytes: WORLD.pool.datumHex } };
}
const entryRow = (e: { head: string; tail: string }, i: number) => ({
  tx_hash: (i + 1).toString(16).padStart(64, 'f'), tx_index: 0, address: composeAddress({ kind: 'script', hash: dep.factoryScriptHash }, null).bech32, value: '2000000',
  asset_list: [{ policy_id: dep.authenPolicy, asset_name: '4d5346', quantity: '1' }], inline_datum: { bytes: factoryDatumHex(csl, e.head, e.tail) },
});
const TOK = { policy_id: WORLD.token.policyId, asset_name: WORLD.token.assetName, asset_name_ascii: 'TOK', fingerprint: 'asset1test', token_registry_metadata: { ticker: 'TOK', name: 'Test token', decimals: 6 }, cip68_metadata: null };

function answer(names: string[]) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const u = new URL(url, 'https://site.test');
    const op = u.pathname.replace('/api/cardano/', '');
    const lp = u.searchParams.get('lp');
    if (op === 'ownpool') asked.push(lp!);
    const body = op === 'ownfactory' ? chain(names).map(entryRow) : op === 'asset' ? [TOK] : op === 'ownpool' && lp === WORLD.lpName ? [poolRow()] : undefined;
    return body === undefined ? new Response('no', { status: 500 }) : new Response(JSON.stringify(body), { status: 200 });
  }));
  return asked;
}

describe('readPoolList', () => {
  it('lists the factory’s pool with its coin, and one it could not read as that, never left out', async () => {
    const other = name(0x11);
    answer([other, WORLD.lpName]);
    const r = await readPoolList(csl, dep);
    if (r.status !== 'ok') throw new Error(r.reason);
    expect(r.data.pools.map((p) => [p.lpName, p.pool?.reserveB ?? null, p.info?.status === 'ok' ? p.info.data?.ticker : null])).toEqual([
      [other, null, null],
      [WORLD.lpName, BigInt(WORLD.pool.reserveB), 'TOK'],
    ]);
    expect([r.data.more, r.data.withoutAda]).toEqual([0, 0]);
  });
  it('reads only the first of a long list, and says how many more there are', async () => {
    const asked = answer(Array.from({ length: LISTED + 3 }, (_, i) => name(i + 1)));
    const r = await readPoolList(csl, dep);
    expect(r.status === 'ok' && r.data.more).toBe(3);
    expect(asked).toHaveLength(LISTED);
  });
  it('a factory that did not answer is unread, with no list', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 500 })));
    expect((await readPoolList(csl, dep)).status).toBe('unread');
  });
});
