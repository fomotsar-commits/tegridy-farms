// What a visitor reads off live OpenSea rows (__fixtures__/openseaOfferRows.js, read 2026-12-04):
// the OFFERS & BIDS panel, and a wallet's own bids on the My Bids tab. Only the network edge
// and the wallet are faked; the feeds go through the real normalizer and the real scope rule.
// Each `it` names what it is red on, on trunk 1fd0269a1.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { normalizeCollectionOffer } from "../lib/offerNormalize";
import { deriveTraitOffers } from "../api-offers";
import {
  NAKA_COLLECTION_BID,
  NAKA_GHOST_TRAIT_BID,
  NAKA_SINGLE_TOKEN_OFFER,
  NAKA_ZONE_TRAIT_BID,
} from "../__fixtures__/openseaOfferRows";

const h = vi.hoisted(() => ({ collectionOffers: [], traitOffers: {}, myBidsPage: { offers: [] } }));

vi.mock("../hooks/useOffers", () => ({
  useCollectionOffers: () => ({ data: h.collectionOffers, isLoading: false, refetch: () => {} }),
  useTraitOffers: () => ({ data: h.traitOffers, isLoading: false, refetch: () => {} }),
}));
vi.mock("../api", () => ({
  getProvider: () => null,
  fetchWalletNfts: () => Promise.resolve({ tokens: [] }),
  shortenAddress: (a) => a,
}));
vi.mock("../lib/proxy", async (importOriginal) => ({
  ...(await importOriginal()),
  openseaGet: () => Promise.resolve(h.myBidsPage),
}));
vi.mock("../contexts/WalletContext", () => ({
  useWalletState: () => ({ isWrongNetwork: false }),
  useWalletActions: () => ({ switchChain: () => {} }),
}));

const { default: BidManager } = await import("./BidManager");
const { CollectionProvider } = await import("../contexts/CollectionContext");

let mounted = [];
async function render(wallet) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <CollectionProvider slug="nakamigos">
        <BidManager wallet={wallet} onConnect={() => {}} addToast={() => {}} onPick={() => {}} tokens={[]} />
      </CollectionProvider>,
    );
  });
  // Let fetchMyBids' read settle and re-render.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  mounted.push({ root, container });
  return container;
}

// The rows were read at about 15:30 UTC on 2026-12-04, and the Nakamigos bids end at about
// 16:06 UTC that day: My Bids hides an ended bid, so the clock is held at the read time.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-04T15:30:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
  mounted.forEach(({ root, container }) => {
    act(() => root.unmount());
    container.remove();
  });
  mounted = [];
});

const textAfter = (c, label) => {
  const t = c.textContent;
  const i = t.indexOf(label);
  return i < 0 ? null : t.slice(i, i + 60);
};

describe("OFFERS & BIDS panel", () => {
  // Red on trunk: deriveTraitOffers read `criteria.trait`, so the live Ghost bid never showed.
  it("lists a live trait bid under TRAIT OFFERS", async () => {
    h.collectionOffers = [NAKA_COLLECTION_BID].map(normalizeCollectionOffer);
    h.traitOffers = deriveTraitOffers([NAKA_GHOST_TRAIT_BID, NAKA_SINGLE_TOKEN_OFFER].map(normalizeCollectionOffer));
    const c = await render(null);
    expect(c.textContent).toContain("TRAIT OFFERS (1)");
    expect(c.textContent).toContain("Type: Ghost");
  });

  // Red on trunk: the panel's own guard read `criteria.trait`, so a trait bid in the collection
  // list stayed there and became BEST COLLECTION OFFER at 4.1 against a 0.08 floor.
  it("keeps a trait bid out of BEST COLLECTION OFFER even if it reaches the panel", async () => {
    h.collectionOffers = [NAKA_ZONE_TRAIT_BID, NAKA_COLLECTION_BID].map(normalizeCollectionOffer);
    h.traitOffers = {};
    const c = await render(null);
    expect(c.textContent).toContain("COLLECTION OFFERS (1)");
    expect(textAfter(c, "BEST COLLECTION OFFER")).toContain("0.0775");
  });
});

describe("My Bids", () => {
  const WALLET = "0x683656e3be20418e044aaa7a9a061ea493995cd0";

  // Red on trunk: a criteria item's 0 or merkle root was read as a token id, and an N-NFT bid
  // showed its whole WETH as the price of one.
  it("names what each bid buys, at its price per NFT", async () => {
    h.collectionOffers = [];
    h.traitOffers = {};
    h.myBidsPage = { offers: [NAKA_COLLECTION_BID, NAKA_GHOST_TRAIT_BID, NAKA_SINGLE_TOKEN_OFFER] };
    const c = await render(WALLET);
    // The tab's rows only: the public panel above has its own "Collection Offer" button.
    const t = c.textContent.slice(c.textContent.indexOf("Bid History"));
    expect(t).toContain("Trait Offer · Type: Ghost");
    expect(t).toContain("Nakamigos #1368");
    expect(t).not.toContain("Nakamigos #0");
    expect(t).not.toContain("#27655151119620500133827604217459179844172248961601577296241816619112614123475");
    // The collection bid is for 2 at 0.0775 each, not one at 0.155.
    expect(t.slice(t.indexOf("Collection Offer"), t.indexOf("Collection Offer") + 60)).toContain("0.0775");
    expect(t).not.toContain("0.1550");
  });
});
