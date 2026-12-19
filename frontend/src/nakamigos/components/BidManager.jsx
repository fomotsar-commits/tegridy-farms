import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { FinePrint } from "../../components/ui/FinePrint";
import { Eth } from "./Icons";
import NftImage from "./NftImage";
import { fetchWalletNfts, shortenAddress, getProvider } from "../api";
import { fetchTokenOffers, acceptOffer } from "../api-offers";
import { useActiveCollection } from "../contexts/CollectionContext";
import { useWalletState, useWalletActions } from "../contexts/WalletContext";
import { openseaGet } from "../lib/proxy";
import { bidScope } from "../lib/offerScope";
import { collectionOfferQuantity } from "../lib/offerNormalize";
import { cancelSeaportOrder } from "../lib/seaportCancel";
import { waitForTxOutcome, txOutcomeResult, toastTxNotice } from "../lib/txOutcome";
import EmptyState from "./EmptyState";
import CollectionOffersPanel from "./CollectionOffersPanel";
import NetProceeds from "./NetProceeds";

const TABS = ["My Bids", "Received Offers", "Bid History"];

const REFRESH_INTERVAL = 30_000;

// ═══ STYLES ═══

const styles = {
  container: {
    width: "100%",
    maxWidth: 960,
    margin: "0 auto",
    padding: "24px 16px",
  },
  title: {
    fontFamily: "var(--heading)",
    fontSize: 30,
    color: "var(--text)",
    marginBottom: 20,
    fontWeight: 800,
    letterSpacing: "-0.025em",
    lineHeight: 1.05,
  },
  tabBar: {
    display: "flex",
    gap: 0,
    marginBottom: 20,
    borderBottom: "1px solid var(--border)",
  },
  tab: (active) => ({
    fontFamily: "var(--mono)",
    fontSize: 12,
    letterSpacing: "0.06em",
    padding: "12px 16px",
    minHeight: 44,
    cursor: "pointer",
    color: active ? "var(--gold)" : "var(--text-dim)",
    borderBottom: active ? "2px solid var(--gold)" : "2px solid transparent",
    background: "none",
    border: "none",
    borderBottomWidth: 2,
    borderBottomStyle: "solid",
    borderBottomColor: active ? "var(--gold)" : "transparent",
    transition: "color 0.2s, border-color 0.2s",
  }),
  card: {
    background: "var(--surface-glass)",
    border: "1px solid var(--border)",
    borderRadius: 6,
    padding: "12px 16px",
    marginBottom: 8,
    display: "flex",
    alignItems: "center",
    gap: 12,
    flexWrap: "wrap",
  },
  nftThumb: {
    width: 52,
    height: 52,
    borderRadius: 4,
    overflow: "hidden",
    flexShrink: 0,
    cursor: "pointer",
    background: "var(--border)",
  },
  cardInfo: {
    flex: 1,
    minWidth: 0,
  },
  cardName: {
    fontFamily: "var(--display)",
    fontSize: 14,
    fontWeight: 600,
    color: "var(--text)",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  cardMeta: {
    fontFamily: "var(--mono)",
    fontSize: 11,
    color: "var(--text-dim)",
    marginTop: 3,
    display: "flex",
    gap: 8,
    flexWrap: "wrap",
  },
  price: {
    fontFamily: "var(--display)",
    fontSize: 16,
    fontWeight: 600,
    color: "var(--text)",
    whiteSpace: "nowrap",
    display: "flex",
    alignItems: "center",
    gap: 4,
  },
  btnCancel: {
    fontFamily: "var(--mono)",
    fontSize: 12,
    color: "var(--red)",
    background: "rgba(255,92,92,0.06)",
    border: "1px solid rgba(255,92,92,0.15)",
    borderRadius: 4,
    padding: "8px 14px",
    minHeight: 36,
    cursor: "pointer",
    whiteSpace: "nowrap",
  },
  btnAccept: {
    fontFamily: "var(--mono)",
    fontSize: 12,
    color: "var(--green, #2fd98b)",
    background: "rgba(47,217,139,0.06)",
    border: "1px solid rgba(47,217,139,0.12)",
    borderRadius: 4,
    padding: "8px 14px",
    minHeight: 36,
    cursor: "pointer",
    whiteSpace: "nowrap",
  },
  btnCounter: {
    fontFamily: "var(--mono)",
    fontSize: 12,
    color: "var(--naka-blue, #ffffff)",
    background: "rgba(255,255,255,0.042)",
    border: "1px solid rgba(255,255,255,0.09)",
    borderRadius: 4,
    padding: "8px 14px",
    minHeight: 36,
    cursor: "pointer",
    whiteSpace: "nowrap",
  },
  btnConnect: {
    fontFamily: "var(--mono)",
    fontSize: 12,
    color: "var(--naka-blue, #ffffff)",
    background: "rgba(255,255,255,0.056)",
    border: "1px solid rgba(255,255,255,0.16)",
    borderRadius: 4,
    padding: "10px 22px",
    cursor: "pointer",
    marginTop: 8,
  },
  empty: {
    fontFamily: "var(--mono)",
    fontSize: 13,
    color: "var(--text-muted)",
    textAlign: "center",
    padding: "40px 16px",
  },
  status: (color) => ({
    fontFamily: "var(--mono)",
    fontSize: 11,
    letterSpacing: "0.04em",
    color,
    textTransform: "uppercase",
  }),
  actions: {
    display: "flex",
    gap: 6,
    flexShrink: 0,
  },
  // skeleton styles moved to SkeletonRows using shared .skeleton CSS class
  refreshNote: {
    fontFamily: "var(--mono)",
    fontSize: 11,
    color: "var(--text-muted)",
    textAlign: "right",
    marginBottom: 8,
  },
};

// Alchemy CDN fallback for collections without IPFS metadataBase
const alchemyCdnUrl = (tokenId, contract) =>
  `https://nft-cdn.alchemy.com/eth-mainnet/${contract}/${tokenId}`;

// ═══ HELPERS ═══

function timeLeft(expiry) {
  if (!expiry) return "";
  const diff = (expiry instanceof Date ? expiry : new Date(expiry)).getTime() - Date.now();
  if (diff <= 0) return "Expired";
  const h = Math.floor(diff / 3600000);
  const d = Math.floor(h / 24);
  if (d > 0) return `${d}d ${h % 24}h left`;
  const m = Math.floor((diff % 3600000) / 60000);
  return h > 0 ? `${h}h ${m}m left` : `${m}m left`;
}

function expiryColor(expiry) {
  if (!expiry) return "var(--text-dim)";
  const ms = (expiry instanceof Date ? expiry : new Date(expiry)).getTime() - Date.now();
  if (ms <= 0) return "var(--red)";
  if (ms < 3600000) return "var(--red)";           // < 1 hour
  if (ms < 86400000) return "var(--gold)";          // < 24 hours
  return "var(--green, #2fd98b)";                   // > 24 hours
}

function isExpiringUrgent(expiry) {
  if (!expiry) return false;
  const ms = (expiry instanceof Date ? expiry : new Date(expiry)).getTime() - Date.now();
  return ms > 0 && ms < 3600000;
}

function bidStatus(order) {
  if (order.cancelled) return { label: "Cancelled", color: "var(--red)" };
  if (order.finalized) return { label: "Fulfilled", color: "var(--green, #2fd98b)" };
  if (order.expiry && order.expiry.getTime() <= Date.now()) return { label: "Expired", color: "var(--text-dim)" };
  return { label: "Active", color: "var(--gold)" };
}

function safePrice(wei) {
  try {
    if (!wei || wei === "0") return 0;
    return Number(BigInt(wei) / BigInt(1e14)) / 1e4;
  } catch {
    return 0;
  }
}

// What one of your bids buys, in words. A collection or trait bid's NFT item holds 0 or a merkle
// root, never a token id: read as one, a collection bid showed as "#0" and a trait bid as "#"
// and a 78-digit number (fixed 2026-12-04).
function bidName(bid, collectionName) {
  const scope = bid.scope;
  if (scope?.kind === "trait") return `Trait Offer · ${scope.trait.type}: ${scope.trait.value}`;
  if (scope?.kind === "some") return "Offer on Selected NFTs";
  if (bid.tokenId) return `${collectionName} #${bid.tokenId}`;
  return "Collection Offer";
}

function normalizeOrder(order) {
  const params = order.protocol_data?.parameters;
  const offer = params?.offer?.[0];
  // PRICE PER NFT, as everywhere else in the marketplace: an N-NFT bid holds N x the price.
  const quantity = collectionOfferQuantity(params);
  let priceWei = offer?.startAmount || "0";
  try {
    if (quantity > 1) priceWei = (BigInt(priceWei) / BigInt(quantity)).toString();
  } catch { /* malformed amount — show the raw value */ }
  // In a Seaport bid the NFT is in consideration — find the ERC721/ERC1155 item (itemType >= 2)
  const nftItem = (params?.consideration || []).find(c => Number(c.itemType) >= 2);
  const scope = bidScope(order);
  // Only an offer on ONE token names a token; see bidName.
  const tokenId = scope?.kind === "token" ? scope.tokenId : null;
  return {
    orderHash: order.order_hash,
    price: safePrice(priceWei),
    priceWei,
    quantity,
    scope,
    maker: params?.offerer,
    tokenId,
    tokenContract: nftItem?.token || null,
    expiry: params?.endTime ? new Date(parseInt(params.endTime) * 1000) : null,
    protocolAddress: order.protocol_address,
    cancelled: order.cancelled,
    finalized: order.finalized,
    createdDate: order.created_date,
    rawOrder: order,
  };
}

function SkeletonRows({ count = 4 }) {
  return Array.from({ length: count }, (_, i) => (
    <div key={i} style={{ border: "1px solid var(--border)", borderRadius: 6, padding: "12px 16px", marginBottom: 8, display: "flex", alignItems: "center", gap: 14 }}>
      <div className="skeleton" style={{ width: 52, height: 52, borderRadius: 4, flexShrink: 0, animationDelay: `${i * 60}ms` }} />
      <div style={{ flex: 1 }}>
        <div className="skeleton" style={{ height: 10, borderRadius: 3, width: "60%", marginBottom: 6, animationDelay: `${i * 60}ms` }} />
        <div className="skeleton" style={{ height: 10, borderRadius: 3, width: "35%", animationDelay: `${i * 60 + 30}ms` }} />
      </div>
    </div>
  ));
}

// ═══ CANCEL BID (Seaport cancelOrders) ═══

async function cancelBid(order) {
  const provider = getProvider();
  if (!provider) return { error: "no-wallet" };

  try {
    const { ethers } = await import("ethers");
    const browserProvider = new ethers.BrowserProvider(provider);
    const signer = await browserProvider.getSigner();

    const params = order.rawOrder?.protocol_data?.parameters || order.protocol_data?.parameters;
    if (!params) return { error: "failed", message: "Missing order parameters" };

    // F630: shared helper reads the live counter + rebuilds OrderComponents so
    // the cancel hits the real order hash (not a phantom that leaves it live).
    // Cancel on the Seaport the bid was SIGNED against, not the hardcoded default —
    // an OpenSea offer that lands on a newer Seaport would otherwise get its cancel
    // sent to 1.5, succeed vacuously, and stay fillable. Null keeps the documented
    // default for orders with no protocol address; unknown targets fail closed at
    // the sink. Mirrors api-offers.cancelOrder:732-734.
    const orderProtocolAddress =
      order.rawOrder?.protocol_address || order.protocol_address || order.protocolAddress || null;
    const tx = await cancelSeaportOrder({ ethers, signer, params, seaportAddress: orderProtocolAddress });
    const done = await waitForTxOutcome(tx);
    if (done.kind !== "success") {
      return txOutcomeResult(done, {
        reverted: { error: "reverted", message: "The cancel reverted on-chain. The bid is still live." },
        ifLanded: "the bid is already cancelled and a second cancel only costs gas.",
      });
    }
    return { success: true, hash: done.hash };
  } catch (err) {
    if (err.code === 4001 || err.code === "ACTION_REJECTED") {
      return { error: "rejected", message: "Transaction cancelled" };
    }
    console.error("Cancel bid error:", err);
    return { error: "failed", message: "Failed to cancel bid" };
  }
}

// ═══ COMPONENT ═══

export default function BidManager({ wallet, onConnect, addToast, onPick, tokens, stats }) {
  const collection = useActiveCollection();
  const { isWrongNetwork } = useWalletState();
  const { switchChain } = useWalletActions();
  const [tab, setTab] = useState(0);
  const [myBids, setMyBids] = useState([]);
  const [receivedOffers, setReceivedOffers] = useState([]);
  const [bidHistory, setBidHistory] = useState([]);
  const [loadingBids, setLoadingBids] = useState(false);
  const [loadingReceived, setLoadingReceived] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  // True when bid history could not be ASKED FOR, as distinct from being empty.
  const [historyUnavailable, setHistoryUnavailable] = useState(false);
  const [cancelling, setCancelling] = useState(null);
  const [accepting, setAccepting] = useState(null);
  const [bidSort, setBidSort] = useState("recent"); // "recent" | "expiring"
  const [fetchError, setFetchError] = useState(null);
  const intervalRef = useRef(null);

  // Token lookup map
  const tokenMap = useMemo(() => {
    const map = new Map();
    if (tokens) {
      for (const t of tokens) map.set(String(t.id), t);
    }
    return map;
  }, [tokens]);

  const resolveToken = useCallback((tokenId) => {
    if (!tokenId) return null;
    return tokenMap.get(String(tokenId)) || null;
  }, [tokenMap]);

  // ═══ FETCH MY BIDS ═══
  const fetchMyBids = useCallback(async () => {
    if (!wallet) return;
    setLoadingBids(true);
    try {
      // `orders/ethereum/seaport/offers` is POST-only upstream since 2026-09-05.
      // The collection route replaces it and honours `maker` as a real filter.
      const data = await openseaGet(`offers/collection/${collection.openseaSlug}/all`, {
        maker: wallet,
        limit: 50,
      });
      const orders = (data.offers || []).map(normalizeOrder);
      // Only active (not cancelled, not finalized, not expired)
      const now = Date.now();
      setMyBids(orders.filter(o => !o.cancelled && !o.finalized && (!o.expiry || o.expiry.getTime() > now)));
    } catch (err) {
      console.warn("Fetch my bids failed:", err.message);
      setFetchError("Failed to load bids. Check your connection.");
    } finally {
      setLoadingBids(false);
    }
  }, [wallet, collection.openseaSlug]);

  // ═══ FETCH RECEIVED OFFERS ═══
  const fetchReceivedOffers = useCallback(async () => {
    if (!wallet) return;
    setLoadingReceived(true);
    try {
      const { tokens: ownedNfts } = await fetchWalletNfts(wallet, collection.contract, collection.metadataBase);
      if (!ownedNfts || ownedNfts.length === 0) {
        setReceivedOffers([]);
        setLoadingReceived(false);
        return;
      }

      // #6: fetch offers for ALL owned tokens, not just the first 20 — a holder
      // with 21+ NFTs could otherwise have a lucrative offer land on token #25,
      // see "no offers received", and never accept it (silent revenue loss).
      // Bounded concurrency (8 at a time) keeps us under the proxy rate limit.
      const CONCURRENCY = 8;
      const results = [];
      for (let i = 0; i < ownedNfts.length; i += CONCURRENCY) {
        const group = ownedNfts.slice(i, i + CONCURRENCY);
        const settled = await Promise.all(
          group.map(async (nft) => {
            const offers = await fetchTokenOffers(nft.id, collection.contract);
            return offers.map((o) => ({ ...o, tokenId: nft.id, tokenName: nft.name, tokenImage: nft.image }));
          }),
        );
        results.push(...settled);
      }

      // Only show live, actionable offers — drop cancelled/finalized/expired so
      // the Accept button never walks into a setApprovalForAll + a dead-order
      // fulfillment_data error (mirrors the fetchMyBids filter above).
      const now = Date.now();
      const live = results.flat().filter(
        (o) => !o.cancelled && !o.finalized && (!o.expiry || o.expiry.getTime() > now),
      );
      setReceivedOffers(live);
    } catch (err) {
      console.warn("Fetch received offers failed:", err.message);
      setFetchError("Failed to load offers. Check your connection.");
    } finally {
      setLoadingReceived(false);
    }
  }, [wallet, collection.contract, collection.metadataBase]);

  // ═══ FETCH BID HISTORY ═══
  const fetchBidHistory = useCallback(async () => {
    if (!wallet) return;
    setLoadingHistory(true);
    try {
      // BID HISTORY HAS NO SOURCE ANY MORE, AND SAYING SO BEATS SHOWING NOTHING.
      //
      // History is by definition the DEAD orders — cancelled, expired, filled.
      // The route that served them (`orders/ethereum/seaport/offers`) is POST-only
      // upstream since 2026-09-05, and its replacement only ever returns live ones:
      // measured 2026-09-05, `offers/collection/{slug}/all` returned 100 of 100 with
      // status ACTIVE, and `status=CANCELLED|EXPIRED|FULFILLED` is IGNORED — each
      // still came back ACTIVE. So there is nothing to filter for.
      //
      // Rendering an empty list here would tell a user "you have never had a bid
      // expire", which is a claim we cannot make. `historyUnavailable` lets the tab
      // say we cannot ask — the same distinction fetchMyListings draws with
      // `fallback`, and the reason it draws it.
      setBidHistory([]);
      setHistoryUnavailable(true);
    } catch (err) {
      console.warn("Fetch bid history failed:", err.message);
      setFetchError("Failed to load bid history. Check your connection.");
    } finally {
      setLoadingHistory(false);
    }
  }, [wallet]);

  // Clear data when collection changes to avoid stale cross-collection display
  useEffect(() => {
    setMyBids([]);
    setReceivedOffers([]);
    setBidHistory([]);
    setFetchError(null);
  }, [collection.contract]);

  // ═══ DATA FETCHING ═══
  const fetchCurrentTab = useCallback(() => {
    setFetchError(null);
    if (tab === 0) fetchMyBids();
    else if (tab === 1) fetchReceivedOffers();
    else if (tab === 2) fetchBidHistory();
  }, [tab, fetchMyBids, fetchReceivedOffers, fetchBidHistory]);

  useEffect(() => {
    fetchCurrentTab();
  }, [fetchCurrentTab]);

  // Auto-refresh — skip ticks while the tab is hidden (F643). The Received
  // Offers tab fans out ~21 OpenSea proxy calls per tick, so polling a
  // background tab was a real rate-limit risk; mirrors TradesPanel's gate.
  useEffect(() => {
    if (!wallet) return;
    intervalRef.current = setInterval(() => { if (!document.hidden) fetchCurrentTab(); }, REFRESH_INTERVAL);
    return () => clearInterval(intervalRef.current);
  }, [wallet, fetchCurrentTab]);

  // ═══ ACTIONS ═══
  const handleCancel = useCallback(async (bid) => {
    if (isWrongNetwork) { addToast?.("Wrong network — please switch to Ethereum Mainnet", "error"); switchChain?.(); return; }
    setCancelling(bid.orderHash);
    addToast?.("Cancelling bid...", "info");

    const result = await cancelBid(bid);

    if (result.success) {
      addToast?.("Bid cancelled successfully!", "success");
      setMyBids((prev) => prev.filter((b) => b.orderHash !== bid.orderHash));
    } else if (result.error === "rejected") {
      addToast?.("Bid cancellation was declined in your wallet.", "info");
    } else if (!toastTxNotice(addToast, result)) {
      addToast?.(result.error === "reverted" ? result.message : "Failed to cancel bid. Please try again.", "error");
    }
    setCancelling(null);
  }, [addToast, isWrongNetwork, switchChain]);

  const handleAccept = useCallback(async (offer) => {
    if (!wallet) return;
    if (isWrongNetwork) { addToast?.("Wrong network — please switch to Ethereum Mainnet", "error"); switchChain?.(); return; }
    setAccepting(offer.orderHash);
    addToast?.("Accepting offer...", "info");

    // Ensure tokenContract is set for NFT approval check in acceptOffer
    const offerWithContract = { ...offer, tokenContract: offer.tokenContract || collection.contract };
    const result = await acceptOffer(offerWithContract);

    if (result.success) {
      addToast?.("Offer accepted successfully!", "success");
      setReceivedOffers((prev) => prev.filter((o) => o.orderHash !== offer.orderHash));
    } else if (result.error === "rejected") {
      addToast?.("Offer acceptance was declined in your wallet.", "info");
    } else if (!toastTxNotice(addToast, result)) {
      addToast?.("Failed to accept offer. Please try again.", "error");
    }
    setAccepting(null);
  }, [wallet, addToast, collection.contract, isWrongNetwork, switchChain]);

  const handleCounter = useCallback((offer) => {
    // Open make offer modal for this token
    const token = resolveToken(offer.tokenId);
    if (token && onPick) onPick(token);
  }, [resolveToken, onPick]);

  // Sorted bids for "My Bids" tab
  const sortedBids = useMemo(() => {
    if (bidSort === "expiring") {
      return [...myBids].sort((a, b) => {
        const aTime = a.expiry ? new Date(a.expiry).getTime() : Infinity;
        const bTime = b.expiry ? new Date(b.expiry).getTime() : Infinity;
        return aTime - bTime;
      });
    }
    return myBids; // default: recent (already sorted desc by created_date from API)
  }, [myBids, bidSort]);

  // #8: surface the strongest offer first — a seller shouldn't have to eyeball
  // every card to find the biggest bid, and the best one shouldn't sit below the
  // fold. Default to highest value.
  const sortedReceived = useMemo(
    () => [...receivedOffers].sort((a, b) => (Number(b.price) || 0) - (Number(a.price) || 0)),
    [receivedOffers],
  );

  // ═══ NOT CONNECTED ═══
  // F698 (T7): the public collection bid book is read-only data (it needs no
  // wallet — useCollectionOffers gates on the collection slug, not an address),
  // so show the Blur-style bid wall to everyone. Only the "manage MY bids" half
  // stays behind the connect prompt below. Additive — the gate is unchanged, it
  // now just sits under a public bid ladder.
  if (!wallet) {
    return (
      <div style={styles.container}>
        <div style={styles.title}>Collection Bids</div>
        <CollectionOffersPanel wallet={wallet} onConnect={onConnect} addToast={addToast} />
        <div className="wallet-connect-prompt">
          <div className="wallet-connect-icon">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 12V7H5a2 2 0 0 1 0-4h14v4" /><path d="M3 5v14a2 2 0 0 0 2 2h16v-5" /><path d="M18 12a2 2 0 0 0 0 4h4v-4Z" />
            </svg>
          </div>
          <h3 className="wallet-connect-title">Connect to manage your bids</h3>
          <p className="wallet-connect-desc">
            Connect your wallet to manage bids, view received offers, and track your {collection.name} bid history.
          </p>
          <button className="btn-primary wallet-connect-btn" onClick={onConnect}>
            Connect Wallet
          </button>
        </div>
      </div>
    );
  }

  // ═══ RENDER ═══
  return (
    <div style={styles.container}>
      <div style={styles.title}>Bid Manager</div>

      <CollectionOffersPanel wallet={wallet} onConnect={onConnect} addToast={addToast} />

      <div style={styles.refreshNote}>Auto-refreshes every 30s</div>

      {/* Tab bar */}
      <div style={styles.tabBar}>
        {TABS.map((label, i) => (
          <button key={label} style={styles.tab(tab === i)} onClick={() => setTab(i)}>
            {label}
          </button>
        ))}
      </div>

      {fetchError && (
        <div className="error-banner" style={{ margin: "0 0 12px" }}>
          {fetchError}
        </div>
      )}

      {/* ═══ MY BIDS TAB ═══ */}
      {tab === 0 && (
        <div>
          {!loadingBids && myBids.length > 0 && (
            <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 10 }}>
              <select
                value={bidSort}
                onChange={(e) => setBidSort(e.target.value)}
                style={{
                  fontFamily: "var(--mono)",
                  fontSize: 12,
                  color: "var(--text-dim)",
                  background: "var(--border)",
                  border: "1px solid var(--border)",
                  borderRadius: 4,
                  padding: "6px 10px",
                  cursor: "pointer",
                  minHeight: 32,
                }}
              >
                <option value="recent">Most Recent</option>
                <option value="expiring">Expiring Soon</option>
              </select>
            </div>
          )}
          {loadingBids ? (
            <SkeletonRows count={4} />
          ) : myBids.length === 0 ? (
            <EmptyState type="bids" />
          ) : (
            sortedBids.map((bid) => {
              const token = resolveToken(bid.tokenId);
              const name = token?.name || bidName(bid, collection.name);
              const image = token?.image || (bid.tokenId && collection.metadataBase ? `${collection.metadataBase}/${bid.tokenId}.png` : null)
                || (bid.tokenId ? alchemyCdnUrl(bid.tokenId, collection.contract) : null);
              const nftForImage = token || { id: bid.tokenId, image, name };
              const urgent = isExpiringUrgent(bid.expiry);

              return (
                <div key={bid.orderHash} style={{
                  ...styles.card,
                  ...(urgent ? {
                    border: "1px solid rgba(255,92,92,0.35)",
                    boxShadow: "none",
                  } : {}),
                }}>
                  {bid.tokenId && (
                    <div
                      style={styles.nftThumb}
                      onClick={() => token && onPick?.(token)}
                    >
                      <NftImage nft={nftForImage} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                    </div>
                  )}
                  <div style={styles.cardInfo}>
                    <div style={styles.cardName}>{name}</div>
                    <div style={styles.cardMeta}>
                      <span style={{ color: expiryColor(bid.expiry) }}>{timeLeft(bid.expiry)}</span>
                      <span style={styles.status("var(--gold)")}>Active</span>
                    </div>
                  </div>
                  <div style={styles.price}>
                    <Eth size={12} /> {(bid.price || 0).toFixed(4)}
                  </div>
                  <div style={styles.actions}>
                    <button
                      style={styles.btnCancel}
                      disabled={cancelling === bid.orderHash}
                      onClick={() => handleCancel(bid)}
                    >
                      {cancelling === bid.orderHash ? "..." : "Cancel"}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* ═══ RECEIVED OFFERS TAB ═══ */}
      {tab === 1 && (
        <div>
          {loadingReceived ? (
            <SkeletonRows count={4} />
          ) : receivedOffers.length === 0 ? (
            <EmptyState type="bidsReceived" />
          ) : (
            sortedReceived.map((offer, i) => {
              const token = resolveToken(offer.tokenId);
              const name = offer.tokenName || token?.name || `${collection.name} #${offer.tokenId}`;
              const image = offer.tokenImage || token?.image || (offer.tokenId && collection.metadataBase ? `${collection.metadataBase}/${offer.tokenId}.png` : null)
                || (offer.tokenId ? alchemyCdnUrl(offer.tokenId, collection.contract) : null);
              const nftForImage = token || { id: offer.tokenId, image, name };

              return (
                <div key={offer.orderHash || i} style={{ ...styles.card, flexDirection: "column", alignItems: "stretch" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    {offer.tokenId && (
                      <div
                        style={styles.nftThumb}
                        onClick={() => token && onPick?.(token)}
                      >
                        <NftImage nft={nftForImage} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                      </div>
                    )}
                    <div style={styles.cardInfo}>
                      <div style={styles.cardName}>{name}</div>
                      <div style={styles.cardMeta}>
                        <span>From: {shortenAddress(offer.maker)}</span>
                        {offer.expiry && <span>{timeLeft(offer.expiry)}</span>}
                        {/* #8/#10: relative-to-floor badge so accept/decline is a
                            one-glance call instead of leaving to check the floor. */}
                        {stats?.floor > 0 && offer.price > 0 && (
                          <span style={{ color: offer.price >= stats.floor ? "var(--green, #2fd98b)" : "var(--red, #ff5c5c)", fontWeight: 600 }}>
                            {Math.round((offer.price / stats.floor) * 100)}% of floor
                          </span>
                        )}
                      </div>
                    </div>
                    <div style={styles.price}>
                      <Eth size={12} /> {(offer.price || 0).toFixed(4)}
                    </div>
                    <div style={styles.actions}>
                      <button
                        style={styles.btnAccept}
                        disabled={accepting === offer.orderHash}
                        onClick={() => handleAccept(offer)}
                      >
                        {accepting === offer.orderHash ? "..." : "Accept"}
                      </button>
                      <button
                        style={styles.btnCounter}
                        onClick={() => handleCounter(offer)}
                      >
                        Counter
                      </button>
                    </div>
                  </div>
                  {/* F666: net-proceeds preview — what the owner receives after
                      fees/royalty if they accept. Display only; accept tx unchanged. */}
                  <NetProceeds price={offer.price} feeBps={offer.feeBps} contract={offer.tokenContract || collection.contract} />
                </div>
              );
            })
          )}
        </div>
      )}

      {/* ═══ BID HISTORY TAB ═══ */}
      {tab === 2 && (
        <div>
          {loadingHistory ? (
            <SkeletonRows count={4} />
          ) : historyUnavailable ? (
            <div className="text-center py-8 px-4">
              <p className="text-sm text-gray-300">Bid history isn&rsquo;t available right now.</p>
              <FinePrint summary="Why">
                <p className="text-xs text-gray-500 mt-1">
                  OpenSea stopped serving past orders through the API we read. This is us being
                  unable to ask &mdash; not a record that you have never had a bid expire. Your
                  live bids in the other tab are unaffected.
                </p>
              </FinePrint>
            </div>
          ) : bidHistory.length === 0 ? (
            <EmptyState type="history" />
          ) : (
            bidHistory.map((bid) => {
              const token = resolveToken(bid.tokenId);
              const name = token?.name || bidName(bid, collection.name);
              const image = token?.image || (bid.tokenId && collection.metadataBase ? `${collection.metadataBase}/${bid.tokenId}.png` : null)
                || (bid.tokenId ? alchemyCdnUrl(bid.tokenId, collection.contract) : null);
              const nftForImage = token || { id: bid.tokenId, image, name };
              const status = bidStatus(bid);

              return (
                <div key={bid.orderHash} style={{ ...styles.card, opacity: 0.7 }}>
                  {bid.tokenId && (
                    <div
                      style={styles.nftThumb}
                      onClick={() => token && onPick?.(token)}
                    >
                      <NftImage nft={nftForImage} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                    </div>
                  )}
                  <div style={styles.cardInfo}>
                    <div style={styles.cardName}>{name}</div>
                    <div style={styles.cardMeta}>
                      {bid.createdDate && (
                        <span>{new Date(bid.createdDate).toLocaleDateString()}</span>
                      )}
                      <span style={styles.status(status.color)}>{status.label}</span>
                    </div>
                  </div>
                  <div style={styles.price}>
                    <Eth size={12} /> {(bid.price || 0).toFixed(4)}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
