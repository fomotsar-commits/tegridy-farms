// Which tokens a bid buys, read from OpenSea rows as they came back live on 2026-12-04
// (__fixtures__/openseaOfferRows.js). Each `it` names what it is red on, on trunk 1fd0269a1.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { bidScope, buysAnyTokenOrder, criteriaBuysAnyToken, singleTrait } from "./offerScope";
import { normalizeCollectionOffer } from "./offerNormalize";
import { bidBook } from "../../lib/gondi/lenderPitch";
import {
  JBAC_COLLECTION_BID,
  JBAC_COLLECTION_BID_PART_FILLED,
  NAKA_COLLECTION_BID,
  NAKA_GHOST_TRAIT_BID,
  NAKA_SINGLE_TOKEN_OFFER,
  NAKA_TWO_TRAIT_BID,
  NAKA_ZONE_TRAIT_BID,
} from "../__fixtures__/openseaOfferRows";

const h = vi.hoisted(() => ({ paths: [], page: null }));
vi.mock("./proxy", async (importOriginal) => ({
  ...(await importOriginal()),
  openseaGet: vi.fn(async (path) => {
    h.paths.push(path);
    return h.page;
  }),
}));

beforeEach(() => {
  h.paths.length = 0;
});

describe("bidScope, on the live shapes", () => {
  it("an offer on one token names that token", () => {
    expect(bidScope(NAKA_SINGLE_TOKEN_OFFER)).toEqual({ kind: "token", tokenId: "1368" });
  });

  it("a collection bid buys any token, part-filled or not", () => {
    expect(bidScope(JBAC_COLLECTION_BID)).toEqual({ kind: "any" });
    expect(bidScope(NAKA_COLLECTION_BID)).toEqual({ kind: "any" });
    expect(bidScope(JBAC_COLLECTION_BID_PART_FILLED)).toEqual({ kind: "any" });
  });

  it("a trait bid with a merkle root is that trait, never a token id", () => {
    expect(bidScope(NAKA_GHOST_TRAIT_BID)).toEqual({ kind: "trait", trait: { type: "Type", value: "Ghost" } });
  });

  // Red on trunk: buysAnyTokenOrder read only the order's NFT item, so criteria 0 passed.
  it("a trait bid whose order says criteria 0 is still a trait bid, not a collection bid", () => {
    expect(bidScope(NAKA_ZONE_TRAIT_BID)).toEqual({ kind: "trait", trait: { type: "Type", value: "Ghost" } });
    expect(buysAnyTokenOrder(NAKA_ZONE_TRAIT_BID)).toBe(false);
  });

  it("a bid on two traits at once is limited, and is the best bid for neither", () => {
    expect(bidScope(NAKA_TWO_TRAIT_BID)).toEqual({ kind: "some" });
    expect(singleTrait(NAKA_TWO_TRAIT_BID.criteria)).toBeNull();
  });

  it("only collection bids buy any token", () => {
    const rows = [JBAC_COLLECTION_BID, NAKA_COLLECTION_BID, JBAC_COLLECTION_BID_PART_FILLED, NAKA_GHOST_TRAIT_BID, NAKA_SINGLE_TOKEN_OFFER, NAKA_TWO_TRAIT_BID, NAKA_ZONE_TRAIT_BID];
    expect(rows.filter(buysAnyTokenOrder).map((r) => r.order_hash)).toEqual([
      JBAC_COLLECTION_BID.order_hash,
      NAKA_COLLECTION_BID.order_hash,
      JBAC_COLLECTION_BID_PART_FILLED.order_hash,
    ]);
  });
});

describe("criteriaBuysAnyToken", () => {
  it("reads OpenSea's live field names", () => {
    expect(criteriaBuysAnyToken(NAKA_COLLECTION_BID.criteria)).toBe(true);
    expect(criteriaBuysAnyToken(NAKA_GHOST_TRAIT_BID.criteria)).toBe(false);
    expect(criteriaBuysAnyToken({ ...NAKA_COLLECTION_BID.criteria, numeric_traits: [{ type: "Level", min: 5 }] })).toBe(false);
    expect(criteriaBuysAnyToken({ ...NAKA_COLLECTION_BID.criteria, encoded_token_ids: "1368,2761" })).toBe(false);
  });
});

describe("the marketplace's collection bids (best offer, order book, depth chart)", () => {
  // Red on trunk: the zone-enforced trait bid passed the order check and became the best bid.
  it("keep only bids that buy any token, at their price per NFT", async () => {
    h.page = { offers: [NAKA_ZONE_TRAIT_BID, NAKA_GHOST_TRAIT_BID, NAKA_SINGLE_TOKEN_OFFER, NAKA_COLLECTION_BID] };
    const { fetchCollectionOffers } = await import("../api-offers");
    const offers = await fetchCollectionOffers("nakamigos");
    expect(h.paths).toEqual(["offers/collection/nakamigos"]);
    expect(offers.map((o) => o.orderHash)).toEqual([NAKA_COLLECTION_BID.order_hash]);
    expect(offers[0].price).toBeCloseTo(0.0775, 6);
  });

  it("a part-filled collection bid still counts, at the same price per NFT (control)", async () => {
    h.page = { offers: [JBAC_COLLECTION_BID_PART_FILLED] };
    const { fetchCollectionOffers } = await import("../api-offers");
    const [only] = await fetchCollectionOffers("junglebay");
    expect(only.price).toBeCloseTo(0.0303, 6);
  });
});

describe("trait offers (the trait panels)", () => {
  // Red on trunk: deriveTraitOffers read `criteria.trait`, which OpenSea no longer sends,
  // so the 32 live Ghost bids showed as "no trait offers".
  it("read OpenSea's live `traits` list off the /all feed", async () => {
    h.page = { offers: [NAKA_GHOST_TRAIT_BID, NAKA_SINGLE_TOKEN_OFFER, NAKA_COLLECTION_BID, NAKA_TWO_TRAIT_BID] };
    const { fetchAllCollectionOffers, deriveTraitOffers } = await import("../api-offers");
    const all = await fetchAllCollectionOffers("nakamigos");
    expect(h.paths).toEqual(["offers/collection/nakamigos/all"]);
    expect(deriveTraitOffers(all)).toEqual({ Type: { Ghost: { priceEth: 4.1, count: 1 } } });
  });

  it("a bid on two traits at once, a single-token offer and a collection bid are not trait offers (control)", async () => {
    const { deriveTraitOffers } = await import("../api-offers");
    const rows = [NAKA_TWO_TRAIT_BID, NAKA_SINGLE_TOKEN_OFFER, NAKA_COLLECTION_BID].map(normalizeCollectionOffer);
    expect(deriveTraitOffers(rows)).toEqual({});
  });
});

describe("the NFT lending card reads the same rule", () => {
  // Red on trunk: the card's own copy checked `numericTraits`; OpenSea sends `numeric_traits`.
  it("a numeric-range bid is not a way out for a lender", () => {
    const range = normalizeCollectionOffer({
      ...JBAC_COLLECTION_BID,
      criteria: { ...JBAC_COLLECTION_BID.criteria, numeric_traits: [{ type: "Level", min: 5, max: 9 }] },
      protocol_data: {
        parameters: {
          ...JBAC_COLLECTION_BID.protocol_data.parameters,
          offer: [{ ...JBAC_COLLECTION_BID.protocol_data.parameters.offer[0], startAmount: "90000000000000000" }],
        },
      },
    });
    const real = normalizeCollectionOffer(JBAC_COLLECTION_BID);
    expect(bidBook([range, real], 0.0278).bestBid).toBeCloseTo(0.0303, 6);
  });
});
