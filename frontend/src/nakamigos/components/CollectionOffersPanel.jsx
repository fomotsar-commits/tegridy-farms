import { useState, useCallback } from "react";
import { Eth } from "./Icons";
import MakeOfferModal from "./MakeOfferModal";
import { useCollectionOffers, useTraitOffers } from "../hooks/useOffers";
import { useActiveCollection } from "../contexts/CollectionContext";
import EmptyState from "./EmptyState";
import { houseBidLabel } from "../../lib/house/houseRegistry.js";

// The venue's own bidder is named, never shown as one more anonymous address: "House ·
// buys 2 (any JBAC)". The count is OpenSea's remaining_quantity when the offer carries it,
// else the order's own quantity (which only a part-filled bid overstates); with neither it
// says "House" alone. Null for every other maker, so they read exactly as before.
function houseMaker(offer, chip) {
  return houseBidLabel(offer?.maker, {
    remaining: offer?.remainingQuantity ?? (offer?.quantityKnown ? offer.quantity : null),
    chip,
  });
}

export default function CollectionOffersPanel({ wallet, onConnect, addToast }) {
  const chip = useActiveCollection()?.chip;
  const { data: collectionOffers = [], isLoading: coLoading, refetch: refetchCO } = useCollectionOffers();
  const { data: traitOffers = {}, isLoading: toLoading, refetch: refetchTO, traitBidsOn } = useTraitOffers();
  const loading = coLoading || toLoading;
  const [showOfferModal, setShowOfferModal] = useState(null); // null | "collection" | { key, value }

  const refreshOffers = useCallback(() => {
    refetchCO();
    refetchTO();
  }, [refetchCO, refetchTO]);

  // Flatten trait offers into a displayable list
  const traitOfferList = [];
  for (const [traitType, values] of Object.entries(traitOffers)) {
    for (const [traitValue, data] of Object.entries(values)) {
      if (data?.priceEth > 0) {
        traitOfferList.push({
          traitType,
          traitValue,
          price: data.priceEth,
          count: data.count || 0,
        });
      }
    }
  }
  traitOfferList.sort((a, b) => b.price - a.price);

  // Trait offers render in their own column — keep them out of the
  // collection-wide list so the same bid isn't counted twice.
  const pureCollectionOffers = collectionOffers.filter((o) => !o?.criteria?.trait);

  const bestCollectionOffer = pureCollectionOffers.length > 0
    ? pureCollectionOffers.reduce((best, o) => (!best || (o.price && o.price > best.price)) ? o : best, null)
    : null;

  return (
    <div style={{
      background: "rgba(255,255,255,0.025)", border: "1px solid rgba(255,255,255,0.09)",
      borderRadius: 6, padding: "20px", marginBottom: 24,
    }}>
      <div style={{
        display: "flex", justifyContent: "space-between", alignItems: "center",
        marginBottom: 16,
      }}>
        <div>
          <div style={{ fontFamily: "var(--pixel)", fontSize: 11, color: "var(--naka-blue)", letterSpacing: "0.1em" }}>
            OFFERS & BIDS
          </div>
          <div style={{ fontFamily: "var(--mono)", fontSize: 12, color: "var(--text-dim)", marginTop: 4 }}>
            Active collection and trait offers from buyers
          </div>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button
            onClick={() => setShowOfferModal("collection")}
            className="btn-primary"
            style={{ fontSize: 11, padding: "8px 14px" }}
          >
            {wallet ? "Collection Offer" : "Connect & Offer"}
          </button>
        </div>
      </div>

      {loading ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "12px 0" }}>
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="skeleton" style={{ height: 44, borderRadius: 6, animationDelay: `${i * 60}ms` }} />
          ))}
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 16 }}>
          {/* Collection Offers */}
          <div>
            <div style={{
              fontFamily: "var(--mono)", fontSize: 11, color: "var(--text-dim)",
              letterSpacing: "0.08em", marginBottom: 10, paddingLeft: 2,
            }}>
              COLLECTION OFFERS ({pureCollectionOffers.length})
            </div>

            {bestCollectionOffer && (
              <div style={{
                background: "rgba(47,217,139,0.04)", border: "1px solid rgba(47,217,139,0.1)",
                borderRadius: 4, padding: "10px 14px", marginBottom: 8,
              }}>
                <div style={{ fontFamily: "var(--mono)", fontSize: 11, color: "var(--green)", letterSpacing: "0.06em" }}>
                  BEST COLLECTION OFFER
                </div>
                <div style={{ fontFamily: "var(--display)", fontSize: 20, fontWeight: 600, color: "var(--text)", marginTop: 4 }}>
                  <Eth size={13} /> {bestCollectionOffer.price != null && Number.isFinite(bestCollectionOffer.price) ? bestCollectionOffer.price.toFixed(4) : "—"}
                </div>
                <div style={{ fontFamily: "var(--mono)", fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
                  {houseMaker(bestCollectionOffer, chip) ?? (bestCollectionOffer.maker ? `by ${bestCollectionOffer.maker.slice(0, 6)}...${bestCollectionOffer.maker.slice(-4)}` : "")}
                </div>
              </div>
            )}

            <div style={{ maxHeight: 200, overflowY: "auto" }}>
              {pureCollectionOffers.length === 0 ? (
                <EmptyState type="collectionOffers" compact />
              ) : (
                pureCollectionOffers.slice(0, 10).map((offer, i) => (
                  <div key={offer.orderHash || i} style={{
                    display: "flex", justifyContent: "space-between", alignItems: "center",
                    padding: "6px 8px", borderBottom: "1px solid var(--border)",
                  }}>
                    <div style={{ fontFamily: "var(--mono)", fontSize: 12, color: "var(--text)" }}>
                      <Eth size={10} /> {offer.price?.toFixed(4) || "—"}
                    </div>
                    <div style={{ fontFamily: "var(--mono)", fontSize: 11, color: "var(--text-muted)" }}>
                      {houseMaker(offer, chip) ?? (offer.maker ? `${offer.maker.slice(0, 6)}...${offer.maker.slice(-4)}` : "")}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Trait Offers */}
          <div>
            <div style={{
              fontFamily: "var(--mono)", fontSize: 11, color: "var(--text-dim)",
              letterSpacing: "0.08em", marginBottom: 10, paddingLeft: 2,
            }}>
              TRAIT OFFERS ({traitOfferList.length})
            </div>

            <div style={{ maxHeight: 260, overflowY: "auto" }}>
              {traitOfferList.length === 0 ? (
                <EmptyState type="traitOffers" compact />
              ) : (
                traitOfferList.slice(0, 15).map((to, i) => (
                  <div
                    key={`${to.traitType}-${to.traitValue}-${i}`}
                    style={{
                      display: "flex", justifyContent: "space-between", alignItems: "center",
                      padding: "6px 8px", borderBottom: "1px solid var(--border)",
                      cursor: traitBidsOn ? "pointer" : "default",
                    }}
                    onClick={traitBidsOn ? () => setShowOfferModal({ key: to.traitType, value: to.traitValue }) : undefined}
                  >
                    <div>
                      <div style={{ fontFamily: "var(--mono)", fontSize: 11, color: "var(--text)" }}>
                        {to.traitType}: {to.traitValue}
                      </div>
                      <div style={{ fontFamily: "var(--mono)", fontSize: 11, color: "var(--text-muted)" }}>
                        {to.count} offer{to.count !== 1 ? "s" : ""}
                      </div>
                    </div>
                    <div style={{ fontFamily: "var(--mono)", fontSize: 12, color: "var(--gold)" }}>
                      <Eth size={10} /> {to.price?.toFixed(4) ?? "\u2014"}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {showOfferModal && (
        <MakeOfferModal
          collection={showOfferModal === "collection" ? true : undefined}
          trait={typeof showOfferModal === "object" ? showOfferModal : undefined}
          onClose={() => setShowOfferModal(null)}
          wallet={wallet}
          onConnect={onConnect}
          addToast={addToast}
          onSuccess={refreshOffers}
        />
      )}
    </div>
  );
}
