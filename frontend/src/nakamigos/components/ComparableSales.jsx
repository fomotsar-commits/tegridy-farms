import { useState, useEffect, useMemo } from "react";
import { Eth } from "./Icons";
import { fetchActivity } from "../api";
import { useActiveCollection } from "../contexts/CollectionContext";

// Shows recent sales of tokens with similar traits to the selected NFT
export default function ComparableSales({ nft, allTokens }) {
  const collection = useActiveCollection();
  const [sales, setSales] = useState([]);
  const [loading, setLoading] = useState(true);
  // The activity feed answers an outage with a sample fixture rather than an
  // error, so "no sales" and "no data" have to be tracked apart.
  const [unavailable, setUnavailable] = useState(false);

  // Find tokens with similar traits
  const similarTokenIds = useMemo(() => {
    if (!nft?.attributes?.length || !allTokens?.length) return [];
    const nftTraits = new Set(nft.attributes.map((a) => `${a.key}::${a.value}`));
    return allTokens
      .filter((t) => t.id !== nft.id)
      .map((t) => {
        const overlap = (t.attributes || []).filter((a) => nftTraits.has(`${a.key}::${a.value}`)).length;
        return { id: t.id, name: t.name, rank: t.rank, overlap };
      })
      .filter((t) => t.overlap >= 2)
      .sort((a, b) => b.overlap - a.overlap)
      .slice(0, 20);
  }, [nft, allTokens]);

  useEffect(() => {
    if (!similarTokenIds.length) { setLoading(false); return; }
    setLoading(true);
    // Guard against a stale response: when `nft` changes this effect re-runs, and an
    // earlier (slower) fetch could resolve last and overwrite the current token's
    // sales with the wrong token's data (also blocks set-state after unmount).
    let cancelled = false;
    fetchActivity({ contract: collection.contract, limit: 50, daysBack: 90 })
      .then((data) => {
        if (cancelled) return;
        // `fetchActivity` degrades to a hand-written sample fixture when every
        // activity source is down (api.js), and those rows carry real-looking
        // token ids and prices. Comping a purchase against invented sales is
        // worse than showing nothing, so the fixture is refused outright and
        // the per-row `sample` flag is a second gate in case the shape of the
        // outage response changes.
        if (data.fallback) { setUnavailable(true); setSales([]); return; }
        setUnavailable(false);
        const idSet = new Set(similarTokenIds.map((t) => t.id));
        const matching = (data.activities || []).filter(
          (a) => a.type === "sale" && a.price && !a.sample && idSet.has(a.token?.id)
        );
        setSales(matching.slice(0, 8));
      })
      .catch(() => { if (!cancelled) { setUnavailable(true); setSales([]); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [similarTokenIds, collection.contract]);

  if (loading && similarTokenIds.length > 0) {
    return (
      <div style={{ marginTop: 16 }}>
        <div style={{
          fontFamily: "var(--mono)", fontSize: 11, color: "var(--text-dim)",
          letterSpacing: "0.08em", marginBottom: 8,
        }}>
          COMPARABLE SALES
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          {Array.from({ length: 3 }, (_, i) => (
            <div key={i} className="skeleton" style={{ height: 32, borderRadius: 4, animationDelay: `${i * 60}ms` }} />
          ))}
        </div>
      </div>
    );
  }
  if (loading) return null;
  // F692 (T11): when we actually had similar tokens to check but found no
  // recent sales, show an explicit empty state instead of vanishing — so the
  // skeleton resolves to a clear terminal state, never a perpetual shimmer.
  if (sales.length === 0) {
    if (similarTokenIds.length === 0) return null; // nothing comparable to look up
    return (
      <div style={{ marginTop: 16 }}>
        <div style={{
          fontFamily: "var(--mono)", fontSize: 11, color: "var(--text-dim)",
          letterSpacing: "0.08em", marginBottom: 8,
        }}>
          COMPARABLE SALES
        </div>
        <div style={{ fontFamily: "var(--mono)", fontSize: 12, color: "var(--text-muted)" }}>
          {unavailable
            ? "Sales history unavailable right now, so no comparison can be drawn."
            : "No comparable sales in the last 90 days."}
        </div>
      </div>
    );
  }

  const validSales = sales.filter((a) => typeof a.price === "number" && Number.isFinite(a.price));
  const avgPrice = validSales.length > 0 ? validSales.reduce((s, a) => s + a.price, 0) / validSales.length : 0;

  return (
    <div style={{ marginTop: 16 }}>
      <div style={{
        fontFamily: "var(--mono)", fontSize: 11, color: "var(--text-dim)",
        letterSpacing: "0.08em", marginBottom: 8,
        display: "flex", alignItems: "center", justifyContent: "space-between",
      }}>
        <span>COMPARABLE SALES ({sales.length})</span>
        <span style={{ color: "var(--gold)" }}>
          Avg: <Eth size={9} />{avgPrice.toFixed(4)}
        </span>
      </div>
      <div className="fx-marketplace-a-resolve" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        {sales.map((sale, i) => (
          <div
            key={sale.hash ? `${sale.hash}-${i}` : `${sale.token?.id}-${i}`}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "6px 10px",
              borderRadius: 4,
              background: "rgba(255,255,255,0.02)",
              border: "1px solid rgba(255,255,255,0.03)",
            }}
          >
            <span style={{ fontFamily: "var(--mono)", fontSize: 12, color: "var(--text)", flex: 1 }}>
              {sale.token?.name || `#${sale.token?.id}`}
            </span>
            <span style={{ fontFamily: "var(--mono)", fontSize: 12, color: "var(--green)", fontWeight: 600 }}>
              <Eth size={10} /> {sale.price?.toFixed(4) ?? "\u2014"}
            </span>
            <span style={{ fontFamily: "var(--mono)", fontSize: 11, color: "var(--text-muted)" }}>
              {formatTimeAgo(sale.time)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function formatTimeAgo(ts) {
  if (!ts) return "\u2014";
  const diff = Math.floor((Date.now() - ts) / 1000);
  if (!Number.isFinite(diff)) return "\u2014";
  if (diff < 60) return "now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  return `${Math.floor(diff / 86400)}d`;
}
