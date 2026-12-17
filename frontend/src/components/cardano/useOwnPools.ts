import { useEffect, useState } from 'react';
import type { Csl } from '../../lib/cardano/csl';
import type { Read } from '../../lib/cardano/chain';
import type { CardanoAsset, PoolState } from '../../lib/cardano/minswapV2';
import { findOwnPool } from '../../lib/cardano/ownPools/chainReads';
import type { OwnPools } from '../../lib/cardano/ownPools/deployment';
import { readPoolList, type PoolListRead } from '../../lib/cardano/ownPools/poolList';

/** The venue's pool for ADA and `token`, a moment after the form stops changing. `key` carries the coin and a read counter: a new counter reads the pool again. */
export function usePool(csl: Csl | null, dep: OwnPools | null, token: CardanoAsset | null, key: string | null) {
  const [read, setRead] = useState<{ key: string; value: Read<PoolState | null> } | null>(null);
  useEffect(() => {
    if (!csl || !dep || !token || !key) return;
    const ac = new AbortController();
    const t = setTimeout(() => {
      void findOwnPool(csl, dep, token, ac.signal).then((value) => {
        if (!ac.signal.aborted) setRead({ key, value });
      });
    }, 300);
    return () => {
      clearTimeout(t);
      ac.abort();
    };
  }, [csl, dep, token, key]);
  return !key ? null : read?.key === key ? read.value : 'loading';
}

/**
 * Every pool in the venue's factory, read as the page opens and again each time `epoch` moves. Not on
 * every press: its reads come out of the few a visitor has a minute (api/cardano.js), which the form needs.
 * The last list stands while the next is read. Null: there is nothing to read yet.
 */
export function usePoolList(csl: Csl | null, dep: OwnPools | null, epoch: number): Read<PoolListRead> | null {
  const [read, setRead] = useState<Read<PoolListRead> | null>(null);
  useEffect(() => {
    if (!csl || !dep) return;
    const ac = new AbortController();
    void readPoolList(csl, dep, ac.signal).then((value) => {
      if (!ac.signal.aborted) setRead(value);
    });
    return () => ac.abort();
  }, [csl, dep, epoch]);
  return read;
}
