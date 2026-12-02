import { RECEIPT_WORDS } from './arrival';
import { daysHeld } from './heat/daysHeld';
import { TIER_FLOORS, type HeatReading } from './heat/heatOracle';
import type { GlowTier } from './glowMoment';
import { MOMENT_PATH, type MomentClip } from './momentShare';

/**
 * THE GLOW (the island, the owner's word 11-20): the moment for held time. It plays the first time the venue
 * reads the connected wallet's heat past a line: 30, 80, 300, 800, the island's tier lines (heatOracle.ts
 * TIER_FLOORS), taken from the tier word the island serves, never from the degrees. The headline is the line
 * crossed ("800°. Elder."); the wallet's own reading sits under it ("You read 823.9° · 949 days held"), so the
 * big number on every card is one a stranger can learn. The post carries the headline word for word (his yes,
 * 11-20 11:36 PM). Once a line has landed for a wallet in this browser it never plays again; a higher line does.
 * Never for a pasted or shared wallet: a moment is the wallet's own.
 */
export interface GlowLineRef { deg: number; tier: GlowTier }
export interface Glow {
  wallet: string;
  line: GlowLineRef;
  /** The wallet's degrees as served. */
  degrees: number;
  /** Days held as the island reckons them, null when it reckoned none (never a zero in its place). */
  days: number | null;
  heldSinceUnix: number | null;
  /** Island coins counted on this reading. */
  coins: number;
  /** The next line ahead; null past Elder. */
  next: GlowLineRef | null;
}

/** The localStorage prefix of each wallet's highest seen line. e2e-solana's test wallet seeds it. */
export const GLOW_SEEN_KEY = 'memetics.glow.';
const KEY = GLOW_SEEN_KEY;
/** The lines seen this tab, kept here too: a browser that keeps nothing still plays a line once a page. */
const seenHere = new Map<string, number>();
/** Raised this tab (landed or not): a card closed before its landing does not rise again on this page. */
const raisedHere = new Set<string>();
const keyOf = (wallet: string) => (wallet.startsWith('0x') ? wallet.toLowerCase() : wallet);

/** The line a reading sits past, from the served tier word; none below 30 and none for a cold wallet. */
export function glowLine(reading: HeatReading): GlowLineRef | null {
  if (reading.isCold || !(reading.degrees > 0)) return null;
  const floor = TIER_FLOORS.find((t) => t.tier === reading.tier);
  if (!floor || floor.floor <= 0 || reading.tier === 'Drifter') return null;
  return { deg: floor.floor, tier: reading.tier as GlowTier };
}

/** The highest line that has landed for this wallet in this browser; 0 when none. */
export function glowSeen(wallet: string): number {
  const k = keyOf(wallet);
  let stored = 0;
  try {
    const v = Number(localStorage.getItem(KEY + k));
    if (Number.isFinite(v) && v > 0) stored = v;
  } catch {
    // A browser that keeps nothing: this tab's memory only.
  }
  return Math.max(stored, seenHere.get(k) ?? 0);
}

/** The line landed: kept, never lowered. */
export function markGlowSeen(wallet: string, deg: number): void {
  const k = keyOf(wallet);
  const best = Math.max(glowSeen(wallet), deg);
  seenHere.set(k, best);
  try {
    localStorage.setItem(KEY + k, String(best));
  } catch {
    // Kept in memory for the tab.
  }
}

/** The glow this reading plays for the connected wallet, or null. */
export function glowFor(reading: HeatReading | null, connected: string | null): Glow | null {
  if (!reading || !connected) return null;
  if (keyOf(reading.address) !== keyOf(connected)) return null;
  const line = glowLine(reading);
  if (!line || line.deg <= glowSeen(reading.address)) return null;
  const above = TIER_FLOORS.filter((t) => t.floor > line.deg && t.floor > 0).at(-1);
  return {
    wallet: reading.address,
    line,
    degrees: reading.degrees,
    days: daysHeld(reading.heldSinceUnix, reading.asOfUnix),
    heldSinceUnix: reading.heldSinceUnix,
    coins: reading.tokenCount,
    next: above ? { deg: above.floor, tier: above.tier as GlowTier } : null,
  };
}

/** The card is the connected wallet's own: false once another wallet, or none, is connected (review of #1395). */
export function glowIsFor(g: Pick<Glow, 'wallet'>, connected: string | null): boolean {
  return connected !== null && keyOf(g.wallet) === keyOf(connected);
}

/**
 * How far the moment's warmth runs (review of #1395). The card takes its line from the tier word; the engine
 * (glowMoment.ts) takes its lines from the degrees. Where the two agree this is the reading itself, to the last
 * decimal. Where they do not, it is held between the card's line and the next one, so the moment still crosses the
 * line the card names last, and shows the card's next line ahead. The reading under the title stays as served.
 */
export function glowWarmth(g: Pick<Glow, 'degrees' | 'line' | 'next'>): number {
  const held = Math.max(g.degrees, g.line.deg);
  // Only a reading at or past the next line is held under it: the engine crosses a line at deg >= its degrees.
  return g.next && held >= g.next.deg ? g.next.deg - 0.01 : held;
}

const raiseKey = (g: Glow) => `${keyOf(g.wallet)}:${g.line.deg}`;
/** Raised already in this tab (landed or not): a card closed before its landing does not rise again on this page. */
export function glowRaisedHere(g: Glow): boolean {
  return raisedHere.has(raiseKey(g));
}
/** The card rose: said from its effect, once it is on the page. */
export function markGlowRaised(g: Glow): void {
  raisedHere.add(raiseKey(g));
}

/** The headline, the card's title and the post's first line. */
export const glowHeadline = (g: Pick<Glow, 'line'>) => `${g.line.deg}°. ${g.line.tier}.`;

/** The post: the headline word for word, the days, the line nobody can buy, and the wallet's card as its one link. */
export function glowPost(g: Glow): { text: string; intent: string } {
  const days = g.days === null ? '' : `${g.days.toLocaleString('en-US')} ${g.days === 1 ? 'day' : 'days'} held. `;
  const text = `${g.line.deg}°. ${g.line.tier} on Jungle Bay Island.\n${days}Nobody can buy a day. ${RECEIPT_WORDS.cardUrl(g.wallet)}`;
  return { text, intent: `https://x.com/intent/post?text=${encodeURIComponent(text)}` };
}

/**
 * The post's moving picture (the island's maker, kind "glow", answer forty-one): the moment as a GIF, drawn from the island's
 * own reading of the wallet, asked by the wallet and the line crossed. The island makes it the first time it is asked that day
 * (202 while it makes it, as a coin's first clip) and keeps it under that day's count of days. The card's Share on X hands it
 * to X with the post's words, as the receipt's does (hooks/useMomentShare.ts); with no GIF to be had, the post goes as before.
 */
export function glowClip(g: Glow): MomentClip {
  const post = glowPost(g);
  return {
    kind: 'glow',
    // An Ethereum account in lower case: the island serves it so and names its file so.
    url: `${MOMENT_PATH}/glow-${keyOf(g.wallet)}-${g.line.deg}.gif`,
    name: `memetics-finance-glow-${g.line.tier.toLowerCase()}.gif`,
    text: post.text,
    intent: post.intent,
  };
}

/** What a line hands at the harbor, as memetics.wtf/motion says it (read 11-20 11:4x PM): 3 Resident, 6 Builder, 9 Elder. */
export const HARBOR_SIGNS: Partial<Record<GlowTier, number>> = { Resident: 3, Builder: 6, Elder: 9 };
export function glowHarborLine(tier: GlowTier): string {
  const n = HARBOR_SIGNS[tier];
  return n ? `You carry ${n} signatures at the harbor now.` : 'At 80° you carry 3 signatures at the harbor.';
}

/** Tests only. `keepSeen`: a new page in the same browser (what landed stays in storage, the tab's memory goes). */
export function clearGlowForTests(o: { keepSeen?: boolean } = {}): void {
  seenHere.clear();
  raisedHere.clear();
  if (!o.keepSeen) {
    try {
      for (const k of Object.keys(localStorage)) if (k.startsWith(KEY)) localStorage.removeItem(k);
    } catch {
      // nothing kept
    }
  }
}
