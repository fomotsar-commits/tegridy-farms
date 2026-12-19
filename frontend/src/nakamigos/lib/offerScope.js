// Which tokens an OpenSea bid buys. Shared by the marketplace (api-offers.js, BidManager.jsx)
// and the NFT lending card (lib/gondi/lenderPitch.ts), so a bid reads the same everywhere.
//
// Two parts of an offer say it, and both must agree before a bid counts as buying ANY token:
//  - the Seaport order's NFT item, which is what the chain will accept: item type 2 or 3 is ONE
//    token; type 4 or 5 with criteria 0 is any token; a non-zero criteria is a merkle root over
//    some tokens only.
//  - OpenSea's `criteria`, which says what the bid was made for. Read live 2026-12-04 on
//    `offers/collection/nakamigos/all`: a trait bid is `traits: [{ type: "Type", value: "Ghost" }]`
//    with `numeric_traits` and `encoded_token_ids` beside it, and on `offers/collection/{slug}`
//    a collection bid is `traits: null, numeric_traits: null, encoded_token_ids: "*"`. The older
//    single `trait: { type, value }` never appeared, and is still read in case it comes back.

const NFT_TYPES = [2, 3, 4, 5];

function nftItem(raw) {
  const items = raw?.protocol_data?.parameters?.consideration;
  if (!Array.isArray(items)) return null;
  return items.find((c) => NFT_TYPES.includes(Number(c?.itemType))) || null;
}

const listed = (v) => Array.isArray(v) && v.length > 0;

/**
 * Does OpenSea's `criteria` say this bid buys any token? No when it names a trait, several
 * traits, a numeric range, or a token list. A missing `criteria` says nothing either way, so the
 * order's own NFT item decides (see buysAnyTokenOrder).
 */
export function criteriaBuysAnyToken(c) {
  if (!c) return true;
  if (c.trait != null) return false;
  if (listed(c.traits)) return false;
  if (listed(c.numeric_traits) || listed(c.numericTraits)) return false;
  if (typeof c.encoded_token_ids === "string" && c.encoded_token_ids !== "" && c.encoded_token_ids !== "*") return false;
  return true;
}

/**
 * The one trait a bid is limited to, as { type, value }. Null for a bid on any token, on a token
 * list or a numeric range, and for a bid on two or more traits at once: that bid buys only
 * tokens with ALL of them, so it is not the best offer for any one of them.
 */
export function singleTrait(c) {
  if (!c) return null;
  const valid = (t) => t && typeof t.type === "string" && t.type !== "" && t.value != null;
  if (listed(c.numeric_traits) || listed(c.numericTraits)) return null;
  if (listed(c.traits)) return c.traits.length === 1 && valid(c.traits[0]) ? { type: c.traits[0].type, value: c.traits[0].value } : null;
  return valid(c.trait) ? { type: c.trait.type, value: c.trait.value } : null;
}

/**
 * What one raw OpenSea offer buys:
 *   { kind: "token", tokenId }  one token (item type 2 or 3)
 *   { kind: "any" }             any token of the collection
 *   { kind: "trait", trait }    tokens with one trait
 *   { kind: "some" }            a token list, a numeric range, or several traits at once
 *   null                        no NFT item to read
 * A criteria item's `identifierOrCriteria` is never a token id: it is 0 or a merkle root.
 */
export function bidScope(raw) {
  const nft = nftItem(raw);
  if (!nft) return null;
  const type = Number(nft.itemType);
  if (type === 2 || type === 3) {
    const id = nft.identifierOrCriteria;
    return { kind: "token", tokenId: id == null || id === "" ? null : String(id) };
  }
  const trait = singleTrait(raw?.criteria);
  if (trait) return { kind: "trait", trait };
  if (String(nft.identifierOrCriteria) === "0" && criteriaBuysAnyToken(raw?.criteria)) return { kind: "any" };
  return { kind: "some" };
}

/**
 * Does this raw OpenSea offer buy ANY token of the collection? Only when its NFT item is a
 * criteria item (item type 4 or 5) with criteria 0 AND its `criteria` names no trait, range or
 * token list.
 *
 * Measured 2026-11-09: OpenSea's `offers/collection/junglebay/all` returned 50 offers, every
 * one item type 2 (0.13 to 0.155 WETH on single JBACs, floor 0.0278): read as collection bids
 * they would have said "a buyer already bids 0.155". `offers/collection/junglebay` returned
 * the real ones (item type 4, criteria 0, best 0.0199).
 */
export function buysAnyTokenOrder(raw) {
  return bidScope(raw)?.kind === "any";
}
