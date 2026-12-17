import { useEffect, useMemo, useState } from 'react';
import { readTokenInfo, type Read, type TokenInfo } from '../../lib/cardano/chain';
import type { CoinLabel } from '../../lib/cardano/orderWatch';
import { parseCoinId } from './lpText';

/** The coin a form is about: typed as its id, read for its ticker and decimals. */
export function useCoin(text: string) {
  const token = useMemo(() => parseCoinId(text), [text]);
  const key = token ? token.policyId + token.assetName : null;
  const [read, setRead] = useState<{ key: string; value: Read<TokenInfo | null> } | null>(null);
  useEffect(() => {
    if (!token || !key) return;
    const ac = new AbortController();
    void readTokenInfo(token.policyId, token.assetName, ac.signal).then((value) => {
      if (!ac.signal.aborted) setRead({ key, value });
    });
    return () => ac.abort();
  }, [token, key]);
  const info: Read<TokenInfo | null> | 'loading' | null = !key ? null : read?.key === key ? read.value : 'loading';
  const known = info !== null && info !== 'loading' && info.status === 'ok' && info.data !== null ? info.data : null;
  const label = useMemo<CoinLabel>(() => ({ ticker: known?.ticker ?? known?.name ?? null, decimals: known?.decimals ?? 0 }), [known]);
  return { token, key, info, known, label };
}

export type CoinRead = ReturnType<typeof useCoin>;
