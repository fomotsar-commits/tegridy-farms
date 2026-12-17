import { useEffect, useState } from 'react';
import { erc20Abi } from 'viem';
import { useHyperEvmClient } from './useHyperEvm';

/**
 * What `spender` may already take of each coin. Null: not read. It only decides whether an approval is a tap of its own
 * before the hold: the send reads every allowance again itself, so a wrong answer here never sends a coin short.
 */
export function useAllowances(tokens: readonly `0x${string}`[], owner: `0x${string}` | undefined, spender: `0x${string}`, refresh: number): readonly (bigint | null)[] {
  const client = useHyperEvmClient();
  const key = tokens.join();
  const [read, setRead] = useState<{ key: string; allowed: readonly (bigint | null)[] } | null>(null);
  const asked = `${owner ?? ''}:${spender}:${key}`;
  useEffect(() => {
    if (!client || !owner) return;
    let live = true;
    const one = async (address: string): Promise<bigint | null> => {
      try {
        return await client.readContract({ address: address as `0x${string}`, abi: erc20Abi, functionName: 'allowance', args: [owner, spender] });
      } catch {
        return null;
      }
    };
    void Promise.all(key.split(',').filter(Boolean).map(one)).then((allowed) => live && setRead({ key: asked, allowed }));
    return () => {
      live = false;
    };
  }, [client, owner, spender, key, asked, refresh]);
  return read?.key === asked ? read.allowed : tokens.map(() => null);
}
