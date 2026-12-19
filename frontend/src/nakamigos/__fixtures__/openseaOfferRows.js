// OpenSea offer rows as READ, not as remembered: each came back through the live proxy
// (https://memetics.finance/api/opensea) on 2026-12-04, one request at a time, and is cut down to
// the fields the marketplace reads. Nothing else in a row was changed.
//
//   offers/collection/junglebay      50 of 50 rows item type 4, criteria 0, collection criteria
//   offers/collection/nakamigos      50 of 50 the same
//   offers/collection/nakamigos/all  32 trait bids (item type 4, a merkle root,
//                                    criteria.traits = [{ type: "Type", value: "Ghost" }]) and
//                                    18 offers on single Ghosts (item type 2, criteria null)
//
// The last three rows are BUILT from the real ones, and say so: no live row had these shapes.

const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
const JBAC = "0xd37264c71e9af940e49795f0d3a8336afaafdda9";
const NAKA = "0xd774557b647330c91bf44cfeab205095f7e6c367";
const ZONE = "0x000056f7000000ece9003ca63978907a00ffd100";
const GHOST_ROOT = "27655151119620500133827604217459179844172248961601577296241816619112614123475";

function row({ hash, criteria, total, remaining, offerer, endTime, nft, fee }) {
  return {
    order_hash: hash,
    criteria,
    price: { currency: "WETH", decimals: 18, value: total },
    remaining_quantity: remaining,
    status: "ACTIVE",
    protocol_data: {
      parameters: {
        offerer,
        zone: ZONE,
        endTime,
        offer: [{ itemType: 1, token: WETH, identifierOrCriteria: "0", startAmount: total }],
        consideration: [nft, { itemType: 1, token: WETH, identifierOrCriteria: "0", startAmount: fee }],
      },
    },
  };
}

const collectionCriteria = (slug, address) => ({
  collection: { slug },
  contract: { address },
  traits: null,
  numeric_traits: null,
  encoded_token_ids: "*",
});

/** A JBAC collection bid for 2, 0.0303 WETH each (offers/collection/junglebay, row 4). */
export const JBAC_COLLECTION_BID = row({
  hash: "0xe93196c70af54f62270c44637ad3a537268d05ef69c3c4de94e027a758c1ebff",
  criteria: collectionCriteria("junglebay", JBAC),
  total: "60600000000000000",
  remaining: 2,
  offerer: "0xcf4e4d461cd766c908bc6a88ed69d341ec0ad309",
  endTime: "1796938380",
  nft: { itemType: 4, token: JBAC, identifierOrCriteria: "0", startAmount: "2" },
  fee: "606000000000000",
});

/** A Nakamigos collection bid for 2, 0.0775 WETH each (offers/collection/nakamigos, row 1). */
export const NAKA_COLLECTION_BID = row({
  hash: "0x694d047480e1f4ee98ba12cdb375084f315ef6461859556964a5b80cb8fed5bd",
  criteria: collectionCriteria("nakamigos", NAKA),
  total: "155000000000000000",
  remaining: 2,
  offerer: "0xc05efb1147d5f077acd8aeeb83ac12e6fe81d6b1",
  endTime: "1796400402",
  nft: { itemType: 4, token: NAKA, identifierOrCriteria: "0", startAmount: "2" },
  fee: "1550000000000000",
});

/** A trait bid, 4.1 WETH for one "Type: Ghost" Nakamigo (offers/collection/nakamigos/all, row 1). */
export const NAKA_GHOST_TRAIT_BID = row({
  hash: "0xc85ced929228fca8b5d9996c041d7ee60f9bf32ecc5c2c31ab73b2f985fc7db5",
  criteria: {
    collection: { slug: "nakamigos" },
    contract: { address: NAKA },
    traits: [{ type: "Type", value: "Ghost" }],
    numeric_traits: null,
    encoded_token_ids: "1368,2761,3648,5187,8834,10365,12320,12729,15690",
  },
  total: "4100000000000000000",
  remaining: 1,
  offerer: "0x683656e3be20418e044aaa7a9a061ea493995cd0",
  endTime: "1796400404",
  nft: { itemType: 4, token: NAKA, identifierOrCriteria: GHOST_ROOT, startAmount: "1" },
  fee: "41000000000000000",
});

/** An offer on Nakamigo #1368 alone, 4.1 WETH (offers/collection/nakamigos/all, row 2). */
export const NAKA_SINGLE_TOKEN_OFFER = row({
  hash: "0xb4d14321933d80352ee4c4123d9a24b7fe8d4e5039c86390b2f9352bb863d992",
  criteria: null,
  total: "4100000000000000000",
  remaining: 1,
  offerer: "0x683656e3be20418e044aaa7a9a061ea493995cd0",
  endTime: "1796400394",
  nft: { itemType: 2, token: NAKA, identifierOrCriteria: "1368", startAmount: "1" },
  fee: "41000000000000000",
});

/** BUILT: the JBAC collection bid after one of its two NFTs was sold into it. */
export const JBAC_COLLECTION_BID_PART_FILLED = { ...JBAC_COLLECTION_BID, order_hash: "0xpartfilled", remaining_quantity: 1 };

/**
 * BUILT: a trait bid whose Seaport item says "any token" (criteria 0) while OpenSea's criteria
 * names the trait, i.e. a trait enforced by the order's zone rather than a merkle root. Not seen
 * live; the order alone would read it as a collection bid, so the criteria must also be read.
 */
export const NAKA_ZONE_TRAIT_BID = {
  ...NAKA_GHOST_TRAIT_BID,
  order_hash: "0xzonetrait",
  protocol_data: {
    parameters: {
      ...NAKA_GHOST_TRAIT_BID.protocol_data.parameters,
      consideration: [
        { itemType: 4, token: NAKA, identifierOrCriteria: "0", startAmount: "1" },
        NAKA_GHOST_TRAIT_BID.protocol_data.parameters.consideration[1],
      ],
    },
  },
};

/** BUILT: a bid on Nakamigos that have BOTH traits; it is the best bid for neither alone. */
export const NAKA_TWO_TRAIT_BID = {
  ...NAKA_GHOST_TRAIT_BID,
  order_hash: "0xtwotraits",
  criteria: {
    ...NAKA_GHOST_TRAIT_BID.criteria,
    traits: [{ type: "Type", value: "Ghost" }, { type: "Hat", value: "Crown" }],
  },
};
