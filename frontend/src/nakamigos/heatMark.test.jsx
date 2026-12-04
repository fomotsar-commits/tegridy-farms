// The island's answer forty §7 E, the owner's yes of 11-28: on the marketplace, each of the
// seven island collections that count toward heat carries one mark, "Counts toward your heat.",
// on its own page (the landing's cards stay as they are: /nakamigos is at its word ceiling).
// The seven are found by chain and address (the registry's, read on chain and pinned to
// __fixtures__/jungleBayFamily.js), never by name: a look-alike carries no mark.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { COLLECTIONS } from "./constants";
import { ADDR, JUNGLETS_SOLANA } from "./__fixtures__/jungleBayFamily";
import { HEAT_MARK, countsTowardHeat } from "./lib/heatMark";
import HeatMark from "./components/HeatMark";
import ExternalHero from "./components/external/ExternalHero";
import { CollectionProvider } from "./contexts/CollectionContext";

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchCollectionStats: vi.fn(async () => ({ floor: 0.1, volume: 100, owners: 1000, supply: null })),
  fetchTokens: vi.fn(async () => ({ tokens: [], continuation: null })),
}));

vi.setConfig({ testTimeout: 30000 });

const SEVEN = ["gnssart", "junglebaygoldcards", "junglebaymemes", "memeticseeds", "junglets", "bojungles", "raretowelie"];
const NAMES_OF_SEVEN = [
  "GNSS Art",
  "Jungle Bay Gold Cards",
  "the memes by jungle bay x mfers artists",
  "Seeds from the Memetic Garden",
  "Junglets",
  "Bojungles",
  "RARE TOWELIE CARDS",
];

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503, headers: { get: () => null }, text: async () => "{}", json: async () => ({}) })));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("which collections count toward heat", () => {
  it("the mark's words are the owner's, exactly", () => {
    expect(HEAT_MARK).toBe("Counts toward your heat.");
  });

  it("exactly the seven the island named, and no other registry entry", () => {
    const marked = Object.keys(COLLECTIONS).filter((slug) => countsTowardHeat(COLLECTIONS[slug]));
    expect(marked.sort()).toEqual([...SEVEN].sort());
    expect(SEVEN.map((s) => COLLECTIONS[s].name)).toEqual(NAMES_OF_SEVEN);
    expect(countsTowardHeat(COLLECTIONS.nakamigos)).toBe(false);
    expect(countsTowardHeat(COLLECTIONS.junglebay)).toBe(false);
  });

  it("each of the seven is the address read on chain, not whatever the registry says today", () => {
    const read = (slug) => (slug === "junglets" ? { chain: "solana", contract: null, solana: { collectionMint: JUNGLETS_SOLANA.collectionMint } } : { chain: COLLECTIONS[slug].chain, contract: ADDR[slug] });
    for (const slug of SEVEN) expect(countsTowardHeat(read(slug)), slug).toBe(true);
  });

  it("a look-alike with the same name and another address carries no mark", () => {
    const fake = "0x000000000000000000000000000000000000dEaD";
    for (const slug of SEVEN.filter((s) => s !== "junglets")) {
      expect(countsTowardHeat({ ...COLLECTIONS[slug], contract: fake }), slug).toBe(false);
    }
    expect(countsTowardHeat({ ...COLLECTIONS.junglets, solana: { ...COLLECTIONS.junglets.solana, collectionMint: "So11111111111111111111111111111111111111112" } })).toBe(false);
    // A name is never the key: a renamed entry at the real address keeps its mark.
    expect(countsTowardHeat({ ...COLLECTIONS.bojungles, name: "Anything", slug: "anything" })).toBe(true);
  });

  it("the same address on another chain is another contract", () => {
    expect(countsTowardHeat({ ...COLLECTIONS.bojungles, chain: "ethereum" })).toBe(false);
    expect(countsTowardHeat({ ...COLLECTIONS.gnssart, chain: "base" })).toBe(false);
  });

  it("an EVM address matches in any case; a Solana address only exactly", () => {
    expect(countsTowardHeat({ ...COLLECTIONS.gnssart, contract: ADDR.gnssart.toLowerCase() })).toBe(true);
    expect(countsTowardHeat({ ...COLLECTIONS.gnssart, contract: `0x${ADDR.gnssart.slice(2).toUpperCase()}` })).toBe(true);
    expect(countsTowardHeat({ ...COLLECTIONS.junglets, solana: { collectionMint: JUNGLETS_SOLANA.collectionMint.toLowerCase() } })).toBe(false);
  });

  it("nothing to read is no mark, never a throw", () => {
    for (const c of [null, undefined, {}, { chain: "ethereum" }, { chain: "solana", contract: null }, { chain: "ethereum", contract: 42 }]) {
      expect(countsTowardHeat(c)).toBe(false);
    }
  });
});

describe("the mark on the marketplace", () => {
  it("each view-only collection's own page carries one mark", () => {
    for (const slug of ["junglebaymemes", "memeticseeds", "junglets", "bojungles", "raretowelie"]) {
      const { unmount } = render(<ExternalHero collection={COLLECTIONS[slug]} stats={{ status: "loading" }} />);
      expect(screen.getAllByText(HEAT_MARK), slug).toHaveLength(1);
      unmount();
    }
  });

  it("a view-only collection's own page carries it; a look-alike's does not", () => {
    const stats = { status: "loading" };
    const { unmount } = render(<ExternalHero collection={COLLECTIONS.bojungles} stats={stats} />);
    expect(screen.getAllByText(HEAT_MARK)).toHaveLength(1);
    unmount();
    render(<ExternalHero collection={{ ...COLLECTIONS.bojungles, contract: "0x000000000000000000000000000000000000dEaD" }} stats={stats} />);
    expect(screen.queryByText(HEAT_MARK)).toBeNull();
  });

  it("a collection that trades here carries it on its own page; Nakamigos and Jungle Bay do not", async () => {
    const { default: Hero } = await import("./components/Hero.jsx");
    const hero = (slug) => render(
      <CollectionProvider slug={slug}>
        <Hero stats={{ floor: null, volume: null, owners: null, supply: null }} tokens={[]} onPick={() => {}} />
      </CollectionProvider>,
    );
    for (const [slug, marks] of [["gnssart", 1], ["junglebaygoldcards", 1], ["nakamigos", 0], ["junglebay", 0]]) {
      const { unmount } = hero(slug);
      expect(screen.queryAllByText(HEAT_MARK), slug).toHaveLength(marks);
      unmount();
    }
  });

  it("the mark is the words, nothing else: no link, no number", () => {
    render(<HeatMark collection={COLLECTIONS.junglets} className="mk-chip" />);
    const mark = screen.getByText(HEAT_MARK);
    expect(mark.textContent).toBe(HEAT_MARK);
    expect(mark.closest("a")).toBeNull();
  });
});
