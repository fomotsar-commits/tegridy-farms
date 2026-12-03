// Island answer forty, §3 piece 2 and §6 A (the owner, 11-28: "when going to add liquidity, the way it
// displays current positions makes it not intuitive to find the actual pools to add to"). Add opens the
// floor of the coin the connected wallet holds: that coin's room with the Add sheet over it. The coins
// are the island's served rows for that wallet (law 3: read, never computed). With no wallet, a pasted
// one, or no island coin held, Add opens /pools as before. Inside a room, the room's own floor, as before.
import { afterEach, describe, expect, it } from 'vitest';
import { heldFloor } from './addRoad';
import { addRoute } from './navConfig';
import { BUNGALOW_STORAGE_KEY, BUNGALOWS } from './bungalows';
import type { HeatBreakdownRow, HeatReading } from './heat/heatOracle';

const SOL_WALLET = 'Upmhw8i6RSLXoj4yGzq9ZYLXb4UzZMRm7BSX8BxCdEd';
const EVM_WALLET = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01';
const mint = (id: string) => BUNGALOWS.find((b) => b.id === id)!.address!;

function row(tokenAddress: string, degrees: number, over: Partial<HeatBreakdownRow> = {}): HeatBreakdownRow {
  return { tokenAddress, chain: 'solana', name: 'x', symbol: 'X', degrees, firstSeenAtUnix: 1, lastTransferAtUnix: 1, retired: false, roomRank: null, roomHolders: null, ...over };
}
function reading(address: string, breakdown: HeatBreakdownRow[], over: Partial<HeatReading> = {}): HeatReading {
  return {
    address, degrees: 50, tier: 'Observer', isCold: false, heldSinceUnix: 1, asOfUnix: 2, tokenCount: breakdown.length, breakdown,
    observedAt: 2, xHandle: null, daysToNextTier: null, daysToPlant: null, ...over,
  };
}

afterEach(() => window.localStorage.clear());

describe('heldFloor: the floor of the island coin the connected wallet holds', () => {
  it('a wallet that holds $BAYLA: her floor', () => {
    expect(heldFloor(reading(SOL_WALLET, [row(mint('bayla'), 12)]), SOL_WALLET)?.id).toBe('bayla');
  });

  it('several coins held: the warmest by the island’s own degrees, the deepest room', () => {
    const r = reading(SOL_WALLET, [row(mint('bayla'), 3), row(mint('soy'), 40), row(mint('bobo'), 9)]);
    expect(heldFloor(r, SOL_WALLET)?.id).toBe('soy');
  });

  it('a tie goes to the hall’s order', () => {
    const r = reading(SOL_WALLET, [row(mint('rizz'), 7), row(mint('bobo'), 7)]);
    expect(heldFloor(r, SOL_WALLET)?.id).toBe('bobo');
  });

  it('nothing for a wallet that is not the one connected: a pasted or shared reading', () => {
    expect(heldFloor(reading(SOL_WALLET, [row(mint('bayla'), 12)]), null)).toBeNull();
    expect(heldFloor(reading(SOL_WALLET, [row(mint('bayla'), 12)]), '6VHowW4pnD4WTGsXhqBp6yxGgC3EExVmYgebSrRNu2tY')).toBeNull();
    // A Solana address is cased: one letter off is another wallet.
    expect(heldFloor(reading(SOL_WALLET, [row(mint('bayla'), 12)]), SOL_WALLET.toLowerCase())).toBeNull();
  });

  it('an Ethereum account is the same account in any case', () => {
    expect(heldFloor(reading(EVM_WALLET, [row(mint('bayla'), 12)]), EVM_WALLET.toLowerCase())?.id).toBe('bayla');
  });

  it('nothing when no coin held has a floor on the venue: an Ethereum coin, a coin with no room, a retired row', () => {
    const towelie = BUNGALOWS.find((b) => b.id === 'toweli')!.address!;
    expect(heldFloor(reading(SOL_WALLET, [row(towelie, 90, { chain: 'ethereum' })]), SOL_WALLET)).toBeNull();
    expect(heldFloor(reading(SOL_WALLET, [row('So11111111111111111111111111111111111111112', 90)]), SOL_WALLET)).toBeNull();
    expect(heldFloor(reading(SOL_WALLET, [row(mint('bayla'), 12, { retired: true })]), SOL_WALLET)).toBeNull();
  });

  it('nothing for a cold wallet or no reading', () => {
    expect(heldFloor(null, SOL_WALLET)).toBeNull();
    expect(heldFloor(reading(SOL_WALLET, [], { isCold: true, degrees: 0 }), SOL_WALLET)).toBeNull();
  });
});

describe('addRoute: where Add opens', () => {
  const bayla = BUNGALOWS.find((b) => b.id === 'bayla')!;
  it('no room and no coin held: the pools list, as before', () => {
    expect(addRoute(null)).toBe('/pools');
  });

  it('no room, a coin held: that coin’s room with the Add sheet open', () => {
    expect(addRoute(bayla)).toBe('/bayla?sheet=add');
  });

  it('inside a room: the room’s own floor, whatever the wallet holds', () => {
    window.localStorage.setItem(BUNGALOW_STORAGE_KEY, 'soy');
    expect(addRoute(bayla)).toBe('/soy?sheet=add');
    expect(addRoute(null)).toBe('/soy?sheet=add');
  });
});
