// Every pool on the island, from the registry alone: the rows of /earn's index (VenuePoolIndex)
// and of the dashboard (IslandDashboard). One list, so the two can never disagree about which
// pools exist or what their terms are.
//
// It reads no chain, on purpose: see VenuePoolIndex.tsx for why a rate is never shown here.
import { BUNGALOWS, DEFAULT_BUNGALOW_ID, VENUE_LADDERS } from './bungalows';
import { TEGRIDY_STAKING_ADDRESS, isDeployed } from './constants';
import { poolShape } from './poolShape';

export const CHAIN_LABEL: Record<string, string> = {
  ethereum: 'Ethereum',
  base: 'Base',
  solana: 'Solana',
  tbd: '—',
};

/** A row, whether it comes from the registry or from constants.ts. */
export interface VenuePoolRow {
  id: string;
  symbol: string;
  name: string;
  chain: string;
  accent?: string;
  terms: string;
  /** A pool of the venue (VENUE_LADDERS), not an island room: never in the island's list or count. */
  venue?: true;
}

/** The venue's own pools under one name, drawn as one block ("Call to Arms": btrumpet, BIG BRAIN). */
export interface VenueBlock {
  name: string;
  rows: VenuePoolRow[];
}

/**
 * The venue's own pools, a block for each name they carry, in the list's order. The block says the
 * name (owner, 2026-12-18: "its call to arms"); inside it, each pool is its coin, as a room's row is
 * (owner, 2026-12-18: "lets build out a call to arms for bigbrain as well"), so two pools never share
 * a way in called "Open Call to Arms".
 */
export function venueBlocks(rows: VenuePoolRow[] = venuePoolRows()): VenueBlock[] {
  const byName = new Map<string, VenuePoolRow[]>();
  for (const r of rows) if (r.venue) byName.set(r.name, [...(byName.get(r.name) ?? []), r]);
  return [...byName].map(([name, rows]) => ({ name, rows }));
}

/**
 * The island's pools alone: every list that numbers or counts the island's pools ("11 pools",
 * "Pool 06 / 11"). A pool of the venue's is drawn in a block of its own (CallToArmsBlock), never
 * as the island's next number (owner, 2026-12-18: "we need a distinct distinction between
 * bungalows and call to arms").
 */
export function islandPoolRows(): VenuePoolRow[] {
  return venuePoolRows().filter((r) => !r.venue);
}

/**
 * The row's lock words, from the registry's shape string. `poolShape` says
 * "Lock ladder · 7d–4y, 0.40×–4.00×"; the row says "Lock 7d–4y, 0.40×–4.00×",
 * the range and the multiplier, which is what a visitor compares across rows.
 * The word "ladder" names the program and lives in the small print.
 */
export function rowTerms(terms: string): string {
  return terms.replace(/^Lock ladder · /, 'Lock ');
}

/** True when the pool's terms include the lock ladder (its share grows with the lock). */
export function hasLadder(terms: string): boolean {
  return /lock ladder/i.test(terms);
}

export function venuePoolRows(): VenuePoolRow[] {
  // Every settled resident that actually has a staking program registered. A
  // bungalow with no `stakePool` has nothing to list, and listing it with a
  // dash would advertise a pool that does not exist.
  const rows: VenuePoolRow[] = BUNGALOWS.filter((b) => b.live && (b.stakePool || b.ladderPool)).map((b) => ({
    id: b.id,
    symbol: b.symbol,
    name: b.name,
    chain: b.chain,
    accent: b.accent,
    terms: poolShape(b),
  }));

  // TOWELI is a row like every other resident's, never a footnote. Its staking
  // program predates the registry, so its row is built here from
  // TEGRIDY_STAKING_ADDRESS (constants.ts) instead of a registry `stakePool`.
  const toweli = BUNGALOWS.find((b) => b.id === DEFAULT_BUNGALOW_ID);
  if (toweli && isDeployed(TEGRIDY_STAKING_ADDRESS)) {
    rows.push({
      id: toweli.id,
      symbol: toweli.symbol,
      name: toweli.name,
      chain: toweli.chain,
      accent: toweli.accent,
      // Staking v1 takes no new stakes (stakingBetaOver.ts): the row offers the claim, not a lock.
      terms: 'Closing: claim only',
    });
  }

  // The venue's own pools (owner, 2026-12-17: Call to Arms), after every resident's: a row each,
  // under its own name, never in the island's canon (the lists set them apart: `venue`).
  for (const v of VENUE_LADDERS) {
    rows.push({ id: v.id, symbol: v.symbol, name: v.title, chain: v.chain, accent: v.accent, terms: poolShape(v), venue: true });
  }
  return rows;
}
