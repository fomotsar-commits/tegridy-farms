import { memo, useEffect, useState } from "react";
import { itemName } from "./externalCopy";
import { shownEth } from "../../lib/formatPrice";

const ItemCard = memo(function ItemCard({ collection, item, onPick, price }) {
  const [broken, setBroken] = useState(false);
  const name = itemName(collection, item);
  return (
    <button
      type="button"
      className="ext-card"
      data-fx-reveal=""
      onClick={() => onPick(item)}
      aria-label={name}
    >
      <div className="nft-card gallery fx-marketplace-b-trace">
        <div className="card-image-wrap">
          {item.image && !broken ? (
            <img src={item.image} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} />
          ) : (
            <div className="ext-image-missing">Image unavailable</div>
          )}
        </div>
        <div className="card-footer">
          <div className="card-name ext-card-name">{name}</div>
          <div className="ext-card-meta">
            <span>#{item.id}</span>
            {price != null && <span className="ext-card-price">{price} ETH</span>}
          </div>
        </div>
      </div>
    </button>
  );
});

function RetryButton({ retryAt, onRetry }) {
  const [now, setNow] = useState(() => Date.now());
  const waiting = retryAt != null && now < retryAt;
  useEffect(() => {
    if (!waiting) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [waiting]);
  const secs = waiting ? Math.ceil((retryAt - now) / 1000) : 0;
  return (
    <button type="button" className="ext-retry-btn" onClick={onRetry} disabled={waiting}>
      {waiting ? `Retry in ${secs}s` : "Retry"}
    </button>
  );
}

// Rows the market returned that failed validation are counted, never hidden.
function droppedLine(dropped) {
  if (!(dropped > 0)) return "";
  return ` ${dropped.toLocaleString("en-US")} more could not be read and ${dropped === 1 ? "is" : "are"} not shown.`;
}

function countLine(collection, items) {
  const source = items.source || collection.market?.name;
  const n = items.list.length.toLocaleString("en-US");
  const more = droppedLine(items.dropped);
  return items.status === "partial"
    ? `Showing at least ${n} items read from ${source}; the rest could not be read.${more}`
    : `Showing ${n} items read from ${source}.${more}`;
}

// What the market read produced: every item it returned, a count that says
// where it came from, and an explicit failure with Retry when it failed.
// "No items" is said only after a read that succeeded and returned none, and
// a collection with no market read says so, with nothing to retry.
// `listings` (a Base buy collection only) maps token id to its buyable listing.
export default function ExternalGallery({ collection, items, onRetry, onPick, notice, listings = null }) {
  const market = collection.market?.name;
  const noRead = items.status === "unavailable" && items.reason === "no-market-read";
  const failed = !noRead && (items.status === "unavailable" || (items.status === "partial" && items.reason !== "page-limit"));

  return (
    <section className="ext-section" aria-label={`${collection.name} items`}>
      {notice}
      {items.status === "loading" && (
        <div className="ext-gallery-status" role="status">
          <span className="spinner" /> Reading items from {market}...
        </div>
      )}
      {noRead && (
        <div className="ext-gallery-status" role="status">
          Items unavailable: this venue reads no market for {collection.name}, so none are shown here.
        </div>
      )}
      {failed && (
        <div className="ext-gallery-status ext-gallery-error" role="status">
          <span>Items could not be read from {market} right now.</span>
          <RetryButton retryAt={items.retryAt} onRetry={onRetry} />
        </div>
      )}
      {items.status === "empty" && (
        <div className="ext-gallery-status" role="status">
          No items were returned by {market} for this collection.
        </div>
      )}
      {(items.status === "ready" || items.status === "partial") && (
        <>
          <div className="ext-gallery-count">{countLine(collection, items)}</div>
          <div className="gallery-grid gallery ext-gallery-grid fx-marketplace-b-grid">
            {items.list.map((item) => (
              <ItemCard key={item.id} collection={collection} item={item} onPick={onPick} price={shownEth(listings?.get(String(item.id))?.priceWei)} />
            ))}
          </div>
        </>
      )}
    </section>
  );
}
