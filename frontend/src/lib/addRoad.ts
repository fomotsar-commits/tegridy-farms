import type { Bungalow } from './bungalows';
import type { HeatReading } from './heat/heatOracle';
import { useLastReading } from './heat/heatStore';
import { sheetRooms } from './sheet';
import { useSolanaSurface } from './solanaSurface';

/** One wallet, as each chain writes it: a Solana address is cased, an Ethereum one is not. */
const sameWallet = (a: string, b: string) => a === b || (a.startsWith('0x') && a.toLowerCase() === b.toLowerCase());

/**
 * The floor Add opens for the connected wallet (island answer forty, §3 piece 2): the room of an island
 * coin it holds, among the rooms whose SOL pool is on the venue. The coins are the island's rows of that
 * wallet's own reading, never a pasted one's. Several: the deepest room by the island's degrees, then the
 * hall's order. Null with no such coin, and the bar's Add stays /pools.
 */
export function heldFloor(reading: HeatReading | null, connected: string | null): Bungalow | null {
  if (!reading || !connected || reading.isCold || !sameWallet(reading.address, connected)) return null;
  let best: { room: Bungalow; degrees: number } | null = null;
  for (const room of sheetRooms()) {
    const row = reading.breakdown.find((r) => !r.retired && r.tokenAddress === room.address);
    if (row && (!best || row.degrees > best.degrees)) best = { room, degrees: row.degrees };
  }
  return best?.room ?? null;
}

/** heldFloor for the hand's Solana wallet, the one that adds to a Solana floor, from the reading Bayla's line made. */
export function useHeldFloor(): Bungalow | null {
  const reading = useLastReading();
  const { surface } = useSolanaSurface();
  return heldFloor(reading, surface?.address ?? null);
}
