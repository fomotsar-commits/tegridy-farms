import { useEffect } from 'react';
import type { BatchRead } from './pendingSwap';

/**
 * Which wallet answers for a batch id. A batch note is read back from the connected wallet
 * (wallet_getCallsStatus), so the layout hands the connector over here once, and the hold
 * reads it without every surface that sends a batch having to carry it.
 */
let current: BatchRead | null = null;
export const batchReader = (): BatchRead | null => current;
export function setBatchReader(read: BatchRead | null): void {
  current = read;
}

interface ConnectorLike {
  getProvider(): Promise<unknown>;
}

export function readerFor(connector: ConnectorLike | null | undefined): BatchRead | null {
  if (!connector) return null;
  return async (id) => {
    const provider = (await connector.getProvider()) as { request?: (a: { method: string; params?: unknown[] }) => Promise<unknown> } | undefined;
    if (!provider?.request) throw new Error('The wallet has no provider to ask.');
    return provider.request({ method: 'wallet_getCallsStatus', params: [id] });
  };
}

export function useBatchReaderBridge(connector: ConnectorLike | null | undefined): void {
  useEffect(() => {
    setBatchReader(readerFor(connector));
    return () => setBatchReader(null);
  }, [connector]);
}
