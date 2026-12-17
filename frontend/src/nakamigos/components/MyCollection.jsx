import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Link } from "react-router-dom";
import { loanDeskAccepts } from "../constants";
import { fetchWalletNfts, shortenAddress } from "../api";
import { fetchMyListings, cancelOrder } from "../api-offers";
import { formatPrice, formatListingPrice } from "../lib/formatPrice";
import { toastTxNotice } from "../lib/txOutcome";
import { exportCSV } from "../lib/csv";
import { Eth } from "./Icons";
import AnimatedCard from "./AnimatedCard";
import Skeleton from "./Skeleton";
import { useActiveCollection } from "../contexts/CollectionContext";
import BulkListingWizard from "./BulkListingWizard";
import BundleListing from "./BundleListing";

function timeLeft(expiry) {
  if (!expiry) return "";
  const diff = (expiry instanceof Date ? expiry : new Date(expiry)).getTime() - Date.now();
  if (diff <= 0) return "Expired";
  const hours = Math.floor(diff / 3600000);
  if (hours >= 24) return `${Math.floor(hours / 24)}d left`;
  if (hours > 0) return `${hours}h left`;
  return `${Math.floor(diff / 60000)}m left`;
}

export default function MyCollection({ wallet, onPick, onConnect, addToast, stats }) {
  const collection = useActiveCollection();
  const [tokens, setTokens] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [totalCount, setTotalCount] = useState(0);
  // The wallet walk is paged. Pages paint as they land so a big wallet isn't a
  // blank screen, which means `tokens` is routinely a PARTIAL set — and every
  // affordance below (bulk list, bundle, CSV export, portfolio value) operates
  // on exactly what is in `tokens`. Until the walk finishes, the surface has to
  // say it is still counting rather than let a partial set read as the wallet.
  const [inventoryComplete, setInventoryComplete] = useState(true);
  const [inventoryError, setInventoryError] = useState(false);
  const [listings, setListings] = useState([]);
  // Three distinct states, deliberately NOT collapsed into "listings.length === 0":
  // in flight, reachable-and-empty, and could-not-reach. Before this, all three
  // rendered as no listings at all, so a seller whose listings were merely
  // unreachable was silently told they had none.
  const [loadingListings, setLoadingListings] = useState(false);
  const [listingsError, setListingsError] = useState(false);
  const [cancelling, setCancelling] = useState(null);
  const [portfolioOpen, setPortfolioOpen] = useState(false);
  const [bulkListOpen, setBulkListOpen] = useState(false);
  const [bundleOpen, setBundleOpen] = useState(false);
  // Cap the initial grid render so a large wallet doesn't mount ~100 animated image
  // cards at once (mobile jank). "Show more" loads the rest in chunks (mirrors Listings).
  const [visibleCount, setVisibleCount] = useState(60);
  // Monotonic counter to discard stale retry responses after collection switch
  const retryGenRef = useRef(0);

  // Map of tokenId -> token (for O(1) lookup in listings render)
  const tokenMap = useMemo(() => {
    const map = new Map();
    for (const t of tokens) map.set(String(t.id), t);
    return map;
  }, [tokens]);

  // Map of tokenId -> listing
  const listingMap = useMemo(() => {
    const map = new Map();
    for (const l of listings) map.set(String(l.tokenId), l);
    return map;
  }, [listings]);

  // Stamp ownership before opening the detail modal. These tokens come from
  // `fetchWalletNfts(wallet)` = Alchemy getNFTsForOwner, so the connected wallet
  // IS the owner by construction — this component can never show a third party's
  // holdings (that's OnChainProfile, which passes its own `address`). Without
  // this, normalizeToken leaves `owner` null and every owner-gated affordance in
  // Modal (List for sale, NFT finance) silently never renders. `orderHash` is
  // carried too so the modal can tell an already-listed token from an unlisted
  // one. Spreads into a new object rather than mutating `tokens`, which is also
  // read by the CSV export, portfolioStats and BulkListingWizard. Stable
  // useCallback because AnimatedCard is memo'd.
  const handlePick = useCallback((nft) => {
    const l = listingMap.get(String(nft.id));
    onPick?.({ ...nft, owner: nft.owner || wallet, orderHash: nft.orderHash || l?.orderHash || null });
  }, [onPick, wallet, listingMap]);

  // Portfolio stats derived from tokens + floor price
  const floorPrice = stats?.floor != null && isFinite(stats.floor) ? stats.floor : null;

  const portfolioStats = useMemo(() => {
    if (tokens.length === 0) return null;
    const avgRank = tokens.reduce((s, n) => s + (n.rank || 0), 0) / tokens.length;
    const rarest = tokens.reduce(
      (best, n) => (!best || (n.rank && n.rank < best.rank)) ? n : best,
      null,
    );
    return {
      portfolioValue: floorPrice != null ? floorPrice * tokens.length : null,
      avgRank: isFinite(avgRank) ? Math.round(avgRank) : null,
      rarest,
    };
  }, [tokens, floorPrice]);

  // CSV export
  const handleExport = useCallback(() => {
    if (!tokens.length) return;
    const rows = tokens.map((n) => ({
      Collection: collection.name,
      "Token ID": n.id,
      Name: n.name || `#${n.id}`,
      Rank: n.rank || "N/A",
      "Est. Value (ETH)": floorPrice != null ? floorPrice.toFixed(4) : "N/A",
      Traits: (n.attributes || []).map((a) => `${a.key}: ${a.value}`).join(", "),
    }));
    exportCSV(rows, `${collection.slug}-portfolio`);
    addToast?.("Portfolio exported as CSV", "success");
  }, [tokens, collection.name, collection.slug, floorPrice, addToast]);

  useEffect(() => {
    if (!wallet) return;
    let mounted = true;
    // Bump generation so any in-flight retry knows it's stale
    retryGenRef.current += 1;
    // Reset stale data from previous collection immediately
    setTokens([]);
    setTotalCount(0);
    setListings([]);
    setLoading(true);
    setError(null);
    setInventoryComplete(true);
    setInventoryError(false);

    fetchWalletNfts(wallet, collection.contract, collection.metadataBase, {
      onPage: (page) => {
        if (!mounted) return;
        setTokens(page.tokens);
        setTotalCount(page.totalCount);
        setInventoryComplete(page.complete);
        setLoading(false);
      },
    }).then((data) => {
      if (!mounted) return;
      setTokens(data.tokens);
      setTotalCount(data.totalCount);
      setInventoryComplete(data.complete !== false);
      setInventoryError(!!data.error);
      setLoading(false);
    }).catch((err) => {
      if (!mounted) return;
      console.warn("MyCollection fetch error:", err.message);
      setError("Failed to load your collection. Please try again.");
      setLoading(false);
    });

    // Fetch active listings for this wallet
    setLoadingListings(true);
    setListingsError(false);
    fetchMyListings(wallet, collection.contract).then(({ listings: rows, fallback }) => {
      if (!mounted) return;
      setListings(rows);
      setListingsError(fallback);
      setLoadingListings(false);
    });

    return () => { mounted = false; };
  }, [wallet, collection.contract, collection.metadataBase]);

  const handleRetry = useCallback(() => {
    if (!wallet) return;
    // Capture current generation so we can discard results if collection switches mid-retry
    const gen = ++retryGenRef.current;
    // Clear stale data so the user sees skeleton loading during retry
    setError(null);
    setTokens([]);
    setTotalCount(0);
    setListings([]);
    setLoading(true);
    setLoadingListings(true);
    setListingsError(false);
    setInventoryComplete(true);
    setInventoryError(false);

    fetchWalletNfts(wallet, collection.contract, collection.metadataBase, {
      onPage: (page) => {
        if (retryGenRef.current !== gen) return;
        setTokens(page.tokens);
        setTotalCount(page.totalCount);
        setInventoryComplete(page.complete);
        setLoading(false);
      },
    }).then((data) => {
      if (retryGenRef.current !== gen) return; // stale -- collection switched
      setTokens(data.tokens);
      setTotalCount(data.totalCount);
      setInventoryComplete(data.complete !== false);
      setInventoryError(!!data.error);
      setLoading(false);
    }).catch(() => {
      if (retryGenRef.current !== gen) return;
      setError("Failed to load. Please try again.");
      setLoading(false);
    });

    fetchMyListings(wallet, collection.contract).then(({ listings: rows, fallback }) => {
      if (retryGenRef.current !== gen) return;
      setListings(rows);
      setListingsError(fallback);
      setLoadingListings(false);
    });
  }, [wallet, collection.contract, collection.metadataBase]);

  const handleCancelListing = useCallback(async (listing) => {
    setCancelling(listing.orderHash);
    addToast?.("Cancelling listing...", "info");

    try {
      const result = await cancelOrder(listing);

      if (result.success) {
        // The cancel's own words when it has them: a free cancel says a sale OpenSea
        // approved in the last 5 minutes can still go through.
        addToast?.(result.message || "Listing cancelled successfully!", "success");
        setListings((prev) => prev.filter((l) => l.orderHash !== listing.orderHash));
      } else if (result.error === "rejected") {
        addToast?.("Listing cancellation was declined in your wallet.", "info");
      } else if (!toastTxNotice(addToast, result)) {
        addToast?.(result.error === "reverted" ? result.message : "Failed to cancel listing. Please try again.", "error");
      }
    } catch (err) {
      console.error("Cancel listing error:", err);
      addToast?.("Failed to cancel listing. Please try again.", "error");
    } finally {
      setCancelling(null);
    }
  }, [addToast]);

  if (!wallet) {
    return (
      <section className="my-collection-section">
        <div className="wallet-connect-prompt">
          <div className="wallet-connect-icon">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 12V7H5a2 2 0 0 1 0-4h14v4" /><path d="M3 5v14a2 2 0 0 0 2 2h16v-5" /><path d="M18 12a2 2 0 0 0 0 4h4v-4Z" />
            </svg>
          </div>
          <h3 className="wallet-connect-title">Connect Your Wallet</h3>
          <p className="wallet-connect-desc">
            Connect your wallet to view, manage, and track your {collection.name} portfolio.
          </p>
          <button className="btn-primary wallet-connect-btn" onClick={onConnect}>
            Connect Wallet
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="my-collection-section">
      <div className="my-collection-header">
        <div>
          <h2 className="fx-marketplace-a-pen" style={{ fontFamily: "var(--serif)", fontSize: 28, fontWeight: 600, color: "var(--text)" }}>
            My NFTs
          </h2>
          <div style={{ fontFamily: "var(--mono)", fontSize: 12, color: "var(--text-dim)", marginTop: 4 }}>
            {shortenAddress(wallet)} {"\u00b7"} {totalCount} {collection.name} owned
            {/* Loaded-vs-owned, whenever the two differ. Bulk List, Bundle and
                Export CSV all act on the loaded set only. */}
            {!inventoryComplete && (
              <span style={{ color: inventoryError ? "var(--red)" : "var(--yellow, #f2c14e)", marginLeft: 8 }}>
                {"\u00b7"} {tokens.length} of {totalCount} loaded
                {inventoryError ? " \u2014 the rest could not be reached" : "\u2026 still loading"}
              </span>
            )}
            {/* In flight / unreachable / known \u2014 three states, never collapsed.
                Rendering nothing while the fetch is open reads as "0 listed",
                which is a claim we have not earned yet. */}
            {loadingListings ? (
              <span style={{ color: "var(--text-muted)", marginLeft: 8 }}>
                {"\u00b7"} checking listings{"\u2026"}
              </span>
            ) : listingsError ? (
              <span style={{ color: "var(--red)", marginLeft: 8 }}>
                {"\u00b7"} listings unavailable
              </span>
            ) : listings.length > 0 ? (
              <span style={{ color: "var(--gold)", marginLeft: 8 }}>
                {"\u00b7"} {listings.length} listed
              </span>
            ) : null}
          </div>
        </div>
        {tokens.length > 0 && (
          <div style={{ display: "flex", gap: 8 }}>
            <button
              onClick={() => setBulkListOpen(true)}
              style={{
                fontFamily: "var(--mono)", fontSize: 11, padding: "8px 16px",
                borderRadius: 4, border: "1px solid var(--naka-blue)",
                background: "rgba(255,255,255,0.07)", color: "var(--accent)",
                cursor: "pointer", letterSpacing: "0.04em", fontWeight: 600,
              }}
            >
              Bulk List
            </button>
            <button
              onClick={() => setBundleOpen(true)}
              style={{
                fontFamily: "var(--mono)", fontSize: 11, padding: "8px 16px",
                borderRadius: 4, border: "1px solid var(--gold)",
                background: "rgba(255,255,255,0.07)", color: "var(--gold)",
                cursor: "pointer", letterSpacing: "0.04em", fontWeight: 600,
              }}
            >
              Bundle
            </button>
            <button
              onClick={handleExport}
              style={{
                fontFamily: "var(--mono)", fontSize: 11, padding: "8px 16px",
                borderRadius: 4, border: "1px solid var(--border)",
                background: "var(--surface-glass)", color: "var(--text-dim)",
                cursor: "pointer", letterSpacing: "0.04em",
              }}
            >
              Export CSV
            </button>
          </div>
        )}
      </div>

      {/* Stats Bar */}
      {!loading && tokens.length > 0 && (
        <div className="fx-marketplace-a-ticks" style={{
          display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))", gap: 10,
          margin: "0 32px 20px",
        }}>
          <div className="analytics-stat-card">
            <div className="analytics-stat-label">NFTs OWNED</div>
            <div className="analytics-stat-value" style={{ color: "var(--naka-blue)" }}>
              {totalCount}
            </div>
          </div>
          <div className="analytics-stat-card">
            <div className="analytics-stat-label">EST. PORTFOLIO VALUE</div>
            <div className="analytics-stat-value" style={{ color: "var(--gold)" }}>
              {portfolioStats?.portfolioValue != null ? (
                <><Eth size={14} /> {formatPrice(portfolioStats.portfolioValue)}</>
              ) : "\u2014"}
            </div>
          </div>
          <div className="analytics-stat-card">
            <div className="analytics-stat-label">FLOOR PRICE</div>
            <div className="analytics-stat-value" style={{ color: "var(--green)" }}>
              {floorPrice != null ? (
                <><Eth size={14} /> {formatPrice(floorPrice)}</>
              ) : "\u2014"}
            </div>
          </div>
          <div className="analytics-stat-card">
            <div className="analytics-stat-label">AVG RANK</div>
            <div className="analytics-stat-value" style={{ color: "var(--purple)" }}>
              {portfolioStats?.avgRank != null ? `#${portfolioStats.avgRank}` : "\u2014"}
            </div>
          </div>
        </div>
      )}

      {/* NFT Finance funnel: only for a collection the loan contract takes (loanDeskAccepts). */}
      {loanDeskAccepts(collection) && !loading && tokens.length > 0 && (
        <Link
          to="/nft-finance"
          aria-label="Borrow WETH against your NFTs in NFT Finance"
          style={{
            display: "flex", alignItems: "center", justifyContent: "space-between",
            gap: 12, margin: "0 32px 16px", padding: "14px 18px",
            background: "rgba(255,255,255,0.042)", border: "1px solid rgba(255,255,255,0.16)",
            borderRadius: 6, textDecoration: "none",
          }}
        >
          <div>
            <div style={{ fontFamily: "var(--mono)", fontSize: 11, color: "var(--gold)", letterSpacing: "0.06em" }}>
              BORROW WITHOUT SELLING
            </div>
            <div style={{ fontFamily: "var(--mono)", fontSize: 12, color: "var(--text-dim)", marginTop: 4 }}>
              Your {collection.name} NFTs can back a WETH loan in NFT Finance
            </div>
          </div>
          <span style={{ fontFamily: "var(--mono)", fontSize: 13, color: "var(--gold)", whiteSpace: "nowrap" }}>{"→"}</span>
        </Link>
      )}

      {/* Listings outage — distinct from "nothing listed". Without this the
          seller sees an absent banner either way and concludes they have no
          live listings, which may be false and is unactionable. */}
      {listingsError && (
        <div className="error-banner" style={{ margin: "0 32px 16px" }}>
          <span>
            Couldn{"’"}t load your listings. Live listings are unaffected, still on-chain.
          </span>
          <button onClick={handleRetry}>Retry</button>
        </div>
      )}

      {/* Active Listings Banner */}
      {listings.length > 0 && (
        <div style={{
          margin: "0 32px 16px", padding: "14px 18px",
          background: "rgba(255,255,255,0.042)", border: "1px solid rgba(255,255,255,0.16)",
          borderRadius: 6,
        }}>
          <div style={{ fontFamily: "var(--mono)", fontSize: 11, color: "var(--gold)", letterSpacing: "0.06em", marginBottom: 10 }}>
            ACTIVE LISTINGS
          </div>
          {listings.map((listing) => {
            const token = tokenMap.get(String(listing.tokenId));
            return (
              <div key={listing.orderHash} style={{
                display: "flex", alignItems: "center", gap: 12,
                padding: "8px 0",
                borderBottom: "1px solid rgba(255,255,255,0.09)",
              }}>
                <div style={{ fontFamily: "var(--display)", fontSize: 13, color: "var(--text)", flex: 1 }}>
                  {token?.name || `#${listing.tokenId}`}
                </div>
                <div style={{ fontFamily: "var(--mono)", fontSize: 13, color: "var(--text)", display: "flex", alignItems: "center", gap: 3 }}>
                  <Eth size={10} /> {formatListingPrice(listing)}
                </div>
                <div style={{ fontFamily: "var(--mono)", fontSize: 11, color: "var(--text-dim)" }}>
                  {timeLeft(listing.expiry)}
                </div>
                <button
                  onClick={() => handleCancelListing(listing)}
                  disabled={cancelling === listing.orderHash}
                  style={{
                    fontFamily: "var(--mono)", fontSize: 11, color: "var(--red)",
                    background: "rgba(255,92,92,0.06)", border: "1px solid rgba(255,92,92,0.15)",
                    borderRadius: 4, padding: "5px 12px", cursor: "pointer", whiteSpace: "nowrap",
                  }}
                >
                  {cancelling === listing.orderHash ? "..." : "Cancel"}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {error && (
        <div className="error-banner" style={{ margin: "0 32px 16px" }}>
          <span>{error}</span>
          <button onClick={handleRetry}>Retry</button>
        </div>
      )}

      {loading ? (
        <div className="gallery-grid gallery" style={{ padding: "0 32px 40px" }}>
          <Skeleton count={8} view="gallery" />
        </div>
      ) : tokens.length === 0 ? (
        <div className="my-collection-empty" style={{ paddingTop: 40 }}>
          <div className="my-collection-empty-icon">0</div>
          <h3 style={{ fontFamily: "var(--display)", fontSize: 16, color: "var(--text-dim)", fontWeight: 500 }}>
            No {collection.name} Found
          </h3>
          <p style={{ fontFamily: "var(--display)", fontSize: 13, color: "var(--text-dim)", marginTop: 8 }}>
            This wallet doesn't hold any {collection.name} NFTs.
          </p>
          <a
            href={`https://opensea.io/collection/${collection.openseaSlug || collection.slug}`}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-secondary"
            style={{ marginTop: 16, padding: "10px 24px", display: "inline-block", textDecoration: "none" }}
          >
            Browse on OpenSea
          </a>
        </div>
      ) : (
        <>
          <div className="gallery-grid gallery" style={{ padding: "0 32px 24px" }}>
            {tokens.slice(0, visibleCount).map((nft, i) => (
              <AnimatedCard
                key={nft.id}
                nft={nft}
                index={i}
                onPick={handlePick}
                view="gallery"
                listingPrice={listingMap.get(String(nft.id))?.price}
              />
            ))}
          </div>
          {tokens.length > visibleCount && (
            <div style={{ textAlign: "center", margin: "0 32px 32px" }}>
              <button
                onClick={() => setVisibleCount((c) => c + 60)}
                style={{
                  fontFamily: "var(--mono)", fontSize: 13, padding: "9px 22px",
                  borderRadius: 4, cursor: "pointer",
                  background: "var(--surface-glass, rgba(255,255,255,0.04))",
                  border: "1px solid var(--border)", color: "var(--text-dim)",
                }}
              >
                Show more ({tokens.length - visibleCount} left)
              </button>
            </div>
          )}

          {/* Portfolio Stats expandable section */}
          {portfolioStats && (
            <div style={{ margin: "0 32px 40px" }}>
              <button
                onClick={() => setPortfolioOpen((o) => !o)}
                style={{
                  width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between",
                  padding: "12px 16px", borderRadius: 6,
                  border: "1px solid var(--border)", background: "var(--surface-glass)",
                  cursor: "pointer", color: "var(--text)",
                }}
              >
                <span style={{ fontFamily: "var(--mono)", fontSize: 12, letterSpacing: "0.06em" }}>
                  PORTFOLIO STATS
                </span>
                <svg
                  width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                  strokeLinecap="round" strokeLinejoin="round"
                  style={{ transform: portfolioOpen ? "rotate(180deg)" : "rotate(0deg)", transition: "transform 0.2s" }}
                >
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>
              {portfolioOpen && (
                <div style={{
                  padding: "16px", marginTop: -1,
                  border: "1px solid var(--border)", borderTop: "none",
                  borderRadius: "0 0 10px 10px", background: "var(--surface-glass)",
                }}>
                  <div className="fx-marketplace-a-ticks" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 12 }}>
                    {portfolioStats.rarest?.rank && (
                      <div className="analytics-stat-card">
                        <div className="analytics-stat-label">RAREST HELD</div>
                        <div className="analytics-stat-value" style={{ color: "var(--yellow)" }}>
                          #{portfolioStats.rarest.rank}
                        </div>
                        <div style={{ fontFamily: "var(--mono)", fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
                          {portfolioStats.rarest.name || `#${portfolioStats.rarest.id}`}
                        </div>
                      </div>
                    )}
                    <div className="analytics-stat-card">
                      <div className="analytics-stat-label">AVG RANK</div>
                      <div className="analytics-stat-value" style={{ color: "var(--purple)" }}>
                        {portfolioStats.avgRank != null ? `#${portfolioStats.avgRank}` : "\u2014"}
                      </div>
                    </div>
                    <div className="analytics-stat-card">
                      <div className="analytics-stat-label">TOTAL HELD</div>
                      <div className="analytics-stat-value" style={{ color: "var(--naka-blue)" }}>
                        {totalCount}
                      </div>
                    </div>
                  </div>
                  <div style={{ marginTop: 16, display: "flex", justifyContent: "flex-end" }}>
                    <button
                      onClick={handleExport}
                      style={{
                        fontFamily: "var(--mono)", fontSize: 11, padding: "8px 20px",
                        borderRadius: 4, border: "1px solid var(--border)",
                        background: "var(--surface-glass)", color: "var(--text-dim)",
                        cursor: "pointer", letterSpacing: "0.04em",
                      }}
                    >
                      Export CSV
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {bundleOpen && (
        <BundleListing
          tokens={tokens}
          wallet={wallet}
          collection={collection}
          onClose={() => setBundleOpen(false)}
          onListingCreated={() => {
            fetchMyListings(wallet, collection.contract).then(({ listings: rows, fallback }) => {
              setListings(rows);
              setListingsError(fallback);
            });
          }}
          stats={stats}
        />
      )}

      {bulkListOpen && (
        <BulkListingWizard
          tokens={tokens}
          wallet={wallet}
          onClose={() => setBulkListOpen(false)}
          onListingCreated={() => {
            // Refresh listings after new listings are created
            fetchMyListings(wallet, collection.contract).then(({ listings: rows, fallback }) => {
              setListings(rows);
              setListingsError(fallback);
            });
          }}
          addToast={addToast}
          onConnect={onConnect}
          stats={stats}
          listingMap={listingMap}
        />
      )}
    </section>
  );
}
