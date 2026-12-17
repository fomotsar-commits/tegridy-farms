import { useMemo } from 'react';
import { useAccount, useReadContracts } from 'wagmi';
import { ERC20_ABI } from '../lib/contracts';

type Hex = `0x${string}`;
const ZERO = '0x0000000000000000000000000000000000000000' as const;

export interface VenuePosition {
  readonly pair: Hex;
  /** The pool shares (TGLP) in the wallet. */
  readonly lp: bigint;
  readonly supply: bigint;
}

export interface VenuePositionsRead {
  /** `off`: no wallet, or no pool to ask about. */
  readonly status: 'off' | 'loading' | 'read';
  /** The pools this wallet holds a share of. */
  readonly held: readonly VenuePosition[];
  /** Pools whose share did not answer: said, never counted as "none". */
  readonly unread: number;
  readonly refetch: () => void;
}

/**
 * The connected wallet's share of each of these pools, on their own chain whatever network the wallet is on.
 * A pool share is a plain ERC-20 in the wallet (the pair itself), so this is balanceOf and totalSupply per pool.
 */
export function useVenuePositions(chainId: number, pairs: readonly Hex[]): VenuePositionsRead {
  const { address } = useAccount();
  const on = !!address && pairs.length > 0;
  const { data, isPending, refetch } = useReadContracts({
    contracts: pairs.flatMap((pair) => [
      { address: pair, abi: ERC20_ABI, functionName: 'balanceOf', args: [address ?? ZERO], chainId } as const,
      { address: pair, abi: ERC20_ABI, functionName: 'totalSupply', chainId } as const,
    ]),
    query: { enabled: on, refetchInterval: 60_000 },
  });
  return useMemo(() => {
    const again = () => void refetch();
    if (!on) return { status: 'off', held: [], unread: 0, refetch: again };
    if (isPending) return { status: 'loading', held: [], unread: 0, refetch: again };
    const held: VenuePosition[] = [];
    let unread = 0;
    pairs.forEach((pair, i) => {
      const lp = data?.[i * 2];
      const supply = data?.[i * 2 + 1];
      if (lp?.status !== 'success' || supply?.status !== 'success') unread += 1;
      else if ((lp.result as bigint) > 0n) held.push({ pair, lp: lp.result as bigint, supply: supply.result as bigint });
    });
    return { status: 'read', held, unread, refetch: again };
  }, [on, isPending, data, pairs, refetch]);
}
