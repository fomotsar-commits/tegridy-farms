import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { shownEth, formatListingPrice, listingsTotalWei } from "../lib/formatPrice";
import { Eth } from "./Icons";
import Usd from "./Usd";
import NftImage from "./NftImage";
import { fulfillSeaportOrder, fulfillSeaportOrdersBatch, getProvider } from "../api";
import { fulfillNativeOrder } from "../lib/orderbook";
import { recordTransaction } from "../lib/transactions";
import { getFriendlyError } from "../lib/errorMessages";
import { toastTxNotice } from "../lib/txOutcome";
import { validateOrderQuick } from "../lib/orderValidator";
import { useActiveCollection } from "../contexts/CollectionContext";
import { useWallet } from "../contexts/WalletContext";
import EmptyState from "./EmptyState";
import OneTransactionTell from "./OneTransactionTell";

export default function ShoppingCart({
  cart,
  onRemove,
  onClear,
  onClose,
  wallet,
  onConnect,
  addToast,
  isOpen,
  listings,
  onRefreshCart,
}) {
  const { slug } = useActiveCollection();
  const { isWrongNetwork } = useWallet();
  const [buying, setBuying] = useState(false);
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [confirming, setConfirming] = useState(false);
  const [estimatedGas, setEstimatedGas] = useState(null);
  const [estimatingGas, setEstimatingGas] = useState(false);
  // Order validation state: Map of item.id -> { status, reason, warnings }
  const [validationResults, setValidationResults] = useState({});
  const [validating, setValidating] = useState(false);
  // Two-tap guard on Clear Cart: the button sits right under SWEEP ALL and wipes
  // a localStorage-persisted, hand-built cart with no undo, so a misclick is a
  // real footgun. First tap arms; second (within a few seconds) actually clears.
  const [confirmClear, setConfirmClear] = useState(false);

  // Detect stale cart prices by comparing with current listings
  const staleItems = useMemo(() => {
    if (!listings?.length || !cart.length) return [];
    return cart.filter(item => {
      const currentListing = listings.find(l => String(l.tokenId) === String(item.id));
      if (!currentListing) return true; // listing may have been removed
      return Math.abs(currentListing.price - item.price) > 1e-6;
    });
  }, [cart, listings]);
  const panelRef = useRef(null);

  // ESC to close — stopImmediatePropagation prevents other Escape handlers from firing
  useEffect(() => {
    if (!isOpen) return;
    const handler = (e) => {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        if (confirming) {
          setConfirming(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [isOpen, onClose, confirming]);

  // Focus trap — focus panel on open and trap Tab key within it
  useEffect(() => {
    if (!isOpen) return;
    if (panelRef.current) panelRef.current.focus();
    const handleTab = (e) => {
      if (e.key !== "Tab" || !panelRef.current) return;
      const focusable = panelRef.current.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey) {
        if (document.activeElement === first || document.activeElement === panelRef.current) { e.preventDefault(); last.focus(); }
      } else {
        if (document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener("keydown", handleTab);
    return () => window.removeEventListener("keydown", handleTab);
  }, [isOpen]);

  // Reset confirmation when cart changes
  useEffect(() => {
    setConfirming(false);
    setEstimatedGas(null);
  }, [cart.length]);

  // Count items missing order data
  const itemsMissingOrder = cart.filter(item => !item.orderHash);
  const purchasableItems = cart.filter(item => item.orderHash);

  const totalPrice = purchasableItems.reduce((sum, item) => sum + (item.price || 0), 0);
  // No item has a live order: there is no total to state and no purchase to start.
  const nothingPurchasable = cart.length > 0 && purchasableItems.length === 0;

  // Gas units for the purchase. OpenSea items share one transaction when there
  // are two or more: 367k measured for three on a mainnet fork (2026-11-15), so
  // 125k each. A lone item, or one from our own order book, is its own
  // transaction (~200k, conservative).
  const seaportCount = purchasableItems.filter(i => !(i.isNative && i.nativeOrder)).length;
  const purchaseGasUnits = useMemo(() => {
    const batchedCount = seaportCount >= 2 ? seaportCount : 0;
    return BigInt(batchedCount * 125_000 + (purchasableItems.length - batchedCount) * 200_000);
  }, [purchasableItems.length, seaportCount]);

  // Estimate gas for the purchase
  const estimateGas = useCallback(async () => {
    if (!wallet) return;
    setEstimatingGas(true);
    // Fallback: the same gas units at ~30 gwei.
    const fallback = () => Number(purchaseGasUnits * 30_000_000_000n) / 1e18;
    try {
      const ethProvider = getProvider();
      if (!ethProvider) {
        setEstimatedGas(fallback());
        return;
      }

      const { ethers } = await import("ethers");
      const provider = new ethers.BrowserProvider(ethProvider);
      const feeData = await provider.getFeeData();
      // Use EIP-1559 pricing: baseFee + maxPriorityFee, fallback to legacy gasPrice
      const gasPrice = feeData.maxFeePerGas || feeData.gasPrice || BigInt(30e9);
      setEstimatedGas(parseFloat(ethers.formatEther(gasPrice * purchaseGasUnits)));
    } catch (err) {
      console.warn("Gas estimation failed:", err.message);
      setEstimatedGas(fallback());
    } finally {
      setEstimatingGas(false);
    }
  }, [wallet, purchaseGasUnits]);

  // Validate all cart items before checkout
  const validateCart = useCallback(async () => {
    if (!cart.length) return;
    setValidating(true);
    const results = {};

    try {
      let ethersProvider = null;
      const ethProvider = getProvider();
      if (ethProvider) {
        const { ethers } = await import("ethers");
        ethersProvider = new ethers.BrowserProvider(ethProvider);
      }

      // Validate all items in parallel
      const validations = await Promise.all(
        cart.map(async (item) => {
          if (!item.orderHash) {
            return { id: item.id, status: "red", reason: "Missing order data", warnings: [] };
          }
          try {
            // PERF: Layer 1+2 only (expiry/freshness + getOrderStatus/ownerOf/
            // isApprovedForAll). The previous validateOrderFillability(...wallet)
            // ran a full Seaport fulfillOrder.staticCall PER ITEM — N heavy
            // eth_calls gating the "Validating orders..." screen on the wallet
            // RPC. handleConfirmSweep re-checks each item's price/listing
            // freshness right before broadcast and Seaport reverts safely on an
            // unfillable order, so the bulk pre-check doesn't need the simulation.
            const result = await validateOrderQuick(ethersProvider, item);
            return { id: item.id, ...result };
          } catch {
            return { id: item.id, status: "yellow", warnings: ["Validation check failed"], layer: 0 };
          }
        })
      );

      for (const v of validations) {
        results[v.id] = v;
      }
    } catch {
      // If validation itself fails, don't block -- mark all as yellow
      for (const item of cart) {
        results[item.id] = { status: "yellow", warnings: ["Could not validate"], layer: 0 };
      }
    }

    setValidationResults(results);
    setValidating(false);

    // Auto-remove items that definitively fail validation
    const removedNames = [];
    for (const item of cart) {
      const v = results[item.id];
      if (v?.status === "red") {
        removedNames.push(`${item.name}: ${v.reason}`);
        onRemove(item.id);
      }
    }
    if (removedNames.length > 0) {
      addToast?.(`Removed ${removedNames.length} invalid item${removedNames.length !== 1 ? "s" : ""} from cart`, "warning");
    }

    return results;
  }, [cart, wallet, onRemove, addToast]);

  // Initiate confirmation step
  const handleSweepClick = useCallback(async () => {
    if (!wallet) {
      onConnect();
      return;
    }

    if (cart.length === 0) return;

    // Check if any items can actually be purchased
    if (purchasableItems.length === 0) {
      addToast?.("No items have order data — cannot purchase. Try adding items from the Listings tab.", "error");
      return;
    }

    // Warn about items missing order data
    if (itemsMissingOrder.length > 0) {
      addToast?.(`${itemsMissingOrder.length} item(s) missing order data and will be skipped`, "warning");
    }

    // Run validation before showing confirmation
    addToast?.("Validating orders...", "info");
    const results = await validateCart();

    // Check if any purchasable items remain after validation removed red items
    const remainingPurchasable = purchasableItems.filter(
      item => !results[item.id] || results[item.id].status !== "red"
    );
    if (remainingPurchasable.length === 0) {
      addToast?.("No valid items remaining in cart", "error");
      return;
    }

    // Show confirmation step and estimate gas
    setConfirming(true);
    estimateGas();
  }, [wallet, cart.length, purchasableItems.length, itemsMissingOrder.length, onConnect, addToast, estimateGas, validateCart]);

  // Execute the actual sweep after confirmation
  const handleConfirmSweep = useCallback(async () => {
    if (isWrongNetwork) {
      addToast?.("Wrong network — please switch to Ethereum Mainnet", "error");
      return;
    }
    setConfirming(false);
    setBuying(true);

    // Re-check freshness/price for every item upfront and collect the still-valid
    // ones (a stale listing reverts on fill — skip it before we spend a click).
    const fresh = [];
    for (const item of purchasableItems) {
      const currentListing = listings?.find(l => String(l.tokenId) === String(item.id));
      if (!currentListing) {
        addToast?.(`${item.name} is no longer listed — skipping`, "warning");
        onRemove(item.id);
        continue;
      }
      if (currentListing.price == null || item.price == null || Math.abs(currentListing.price - item.price) > 1e-6) {
        addToast?.(`${item.name} price changed (${item.price} → ${currentListing.price} ETH) — skipping`, "warning");
        onRemove(item.id);
        continue;
      }
      fresh.push(item);
    }

    if (fresh.length === 0) {
      setBuying(false);
      setProgress({ current: 0, total: 0 });
      setEstimatedGas(null);
      return;
    }

    const finish = () => {
      setBuying(false);
      setProgress({ current: 0, total: 0 });
      setEstimatedGas(null);
    };

    // Every OpenSea listing in the cart goes in ONE transaction, on any wallet
    // (api.js fulfillSeaportOrdersBatch, Seaport's fulfillAvailableAdvancedOrders).
    // Listings from our own order book still go one at a time below.
    const seaportItems = fresh.filter(i => !(i.isNative && i.nativeOrder));
    const batched = seaportItems.length >= 2;
    if (batched) {
      addToast?.(`Preparing one purchase for ${seaportItems.length} items...`, "info");
      const res = await fulfillSeaportOrdersBatch(seaportItems, { buyerAddress: wallet });
      const bought = res.bought ?? [];
      const missed = res.missed ?? [];
      for (const item of bought) {
        recordTransaction({ type: "buy", nft: item, price: item.price, hash: res.hash, wallet, slug });
        onRemove(item.id);
      }
      const gone = missed.filter(m => m.gone);
      for (const m of gone) onRemove(m.listing.id);
      const kept = missed.filter(m => !m.gone);
      if (bought.length) addToast?.(`Bought ${bought.length} item${bought.length !== 1 ? "s" : ""} in one transaction`, "success");
      if (gone.length) {
        // Skipped is not always sold: a cancelled listing, or OpenSea's 5-minute go-ahead running out, reads the same.
        addToast?.(`${gone.length} item${gone.length !== 1 ? "s were" : " was"} not bought (sold, cancelled or timed out) and came out of your cart. You were not charged for ${gone.length !== 1 ? "them" : "it"}.`, "warning");
      }
      if (kept.length) {
        addToast?.(`${kept.length} item${kept.length !== 1 ? "s" : ""} could not be bought and stayed in your cart: ${getFriendlyError(kept[0].reason)}`, "error");
      }
      if (res.error === "rejected") {
        addToast?.("Purchase cancelled", "info");
        return finish();
      }
      // Unconfirmed, replaced, out of ETH: stop rather than send more blind.
      if (toastTxNotice(addToast, res)) return finish();
      if (res.error === "insufficient") {
        addToast?.(res.message, "error");
        return finish();
      }
      // Every other stop carries its own sentence, and says it even when an item was
      // also missed: a purchase that failed on chain spent gas. Only these two are
      // already said item by item above.
      if (res.error && res.error !== "build-failed" && res.error !== "none-bought") {
        addToast?.(getFriendlyError(res.message || res.error), "error");
        return finish();
      }
    }

    // One confirmation per item: our own order book's listings, or a lone item.
    const oneByOne = batched ? fresh.filter(i => i.isNative && i.nativeOrder) : fresh;
    setProgress({ current: 0, total: oneByOne.length });
    for (let i = 0; i < oneByOne.length; i++) {
      const item = oneByOne[i];
      setProgress({ current: i + 1, total: oneByOne.length });
      addToast?.(`Buying ${item.name}... (${i + 1}/${oneByOne.length})`, "info");

      const result = item.isNative && item.nativeOrder
        ? await fulfillNativeOrder(item.nativeOrder)
        : await fulfillSeaportOrder(item, { buyerAddress: wallet });

      if (result.success) {
        recordTransaction({ type: "buy", nft: item, price: item.price, hash: result.hash, wallet, slug });
        addToast?.(`Purchased ${item.name}!`, "success");
        onRemove(item.id);
      } else if (result.error === "rejected") {
        addToast?.("Transaction cancelled by user", "info");
        break;
      } else if (result.error === "stale") {
        // Dead listing (sniped/sold/cancelled) — drop it from the cart and keep
        // sweeping the rest rather than re-trying a doomed fill.
        addToast?.(`${item.name} is no longer available — removed from cart`, "warning");
        onRemove(item.id);
        continue;
      } else if (toastTxNotice(addToast, result)) {
        // Unconfirmed or replaced: stop here rather than send more blind. The
        // item stays in the cart and the notice says to check before resending.
        break;
      } else {
        const friendly = getFriendlyError(result.message || result.error || "Transaction failed");
        addToast?.(`Failed to buy ${item.name} — ${friendly}`, "error");
        continue;
      }
    }

    setBuying(false);
    setProgress({ current: 0, total: 0 });
    setEstimatedGas(null);
  }, [purchasableItems, listings, onRemove, addToast, wallet, slug, isWrongNetwork]);

  const handleCancelConfirm = useCallback(() => {
    setConfirming(false);
    setEstimatedGas(null);
  }, []);

  return (
    <>
      {/* Backdrop */}
      <div
        onClick={onClose}
        aria-hidden="true"
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 8000,
          background: "rgba(0,0,0,0.55)",
          opacity: isOpen ? 1 : 0,
          pointerEvents: isOpen ? "auto" : "none",
          transition: "opacity 0.15s ease",
        }}
      />

      {/* Drawer */}
      <aside
        ref={panelRef}
        className="cart-drawer"
        tabIndex={-1}
        role="dialog"
        aria-label="Shopping cart"
        aria-modal="true"
        // When closed the drawer is only slid off-screen (translateX), so without
        // `inert` its Close/Remove/Sweep/Clear controls stay in the keyboard tab
        // order and a11y tree. `inert` removes them from both while closed.
        {...(isOpen ? {} : { inert: "" })}
        // `bottom` lives in App.css (.cart-drawer): on a phone the drawer
        // ends above the fixed bottom nav.
        style={{
          position: "fixed",
          top: 0,
          right: 0,
          width: "min(380px, 100vw)",
          maxWidth: "100vw",
          zIndex: 8001,
          background: "var(--surface, #111)",
          borderLeft: "1px solid var(--border, #222)",
          display: "flex",
          flexDirection: "column",
          transform: isOpen ? "translateX(0)" : "translateX(100%)",
          transition: "transform 0.15s ease",
          boxShadow: isOpen ? "-8px 0 40px rgba(0,0,0,0.6)" : "none",
          outline: "none",
        }}
      >
        {/* Header */}
        <div style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          padding: "18px 20px 14px",
          borderBottom: "1px solid var(--border, #222)",
        }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{
              fontFamily: "var(--display)",
              fontSize: 16,
              fontWeight: 700,
              color: "var(--text, #eee)",
              letterSpacing: "0.04em",
            }}>
              CART
            </span>
            {cart.length > 0 && (
              <span style={{
                fontFamily: "var(--mono)",
                fontSize: 12,
                fontWeight: 700,
                color: "var(--bg, #000)",
                background: "var(--gold, #c6f432)",
                borderRadius: 6,
                padding: "2px 8px",
                minWidth: 20,
                textAlign: "center",
                lineHeight: "16px",
              }}>
                {cart.length}
              </span>
            )}
          </div>
          <button
            onClick={onClose}
            aria-label="Close cart"
            style={{
              fontFamily: "var(--mono)",
              fontSize: 18,
              color: "var(--text-dim)",
              background: "none",
              border: "none",
              cursor: "pointer",
              padding: "10px 12px",
              minWidth: 44,
              minHeight: 44,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              lineHeight: 1,
            }}
          >
            ✕
          </button>
        </div>

        {/* Items or empty state */}
        <div style={{
          flex: 1,
          overflowY: "auto",
          padding: "10px 0",
        }}>
          {cart.length === 0 ? (
            <EmptyState type="cart" style={{ height: "100%", display: "flex", flexDirection: "column", justifyContent: "center" }} />
          ) : (
            cart.map((item) => (
              <div
                key={item.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                  padding: "10px 20px",
                  borderBottom: "1px solid var(--border)",
                  transition: "background 0.15s",
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = "var(--border)"; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}
              >
                {/* Thumbnail */}
                <div style={{
                  width: 52,
                  height: 52,
                  borderRadius: 4,
                  overflow: "hidden",
                  flexShrink: 0,
                  border: "1px solid var(--border, #222)",
                }}>
                  <NftImage
                    nft={item}
                    style={{ width: "100%", height: "100%", objectFit: "cover" }}
                  />
                </div>

                {/* Info */}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{
                    fontFamily: "var(--display)",
                    fontSize: 13,
                    fontWeight: 600,
                    color: "var(--text, #eee)",
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                  }}>
                    {item.name}
                  </div>
                  <div style={{
                    fontFamily: "var(--mono)",
                    fontSize: 13,
                    color: "var(--gold, #c6f432)",
                    marginTop: 2,
                    display: "flex",
                    alignItems: "center",
                    gap: 3,
                  }}>
                    <Eth />
                    {item.price != null ? formatListingPrice(item) : "—"}
                  </div>
                </div>

                {/* Validation status indicator */}
                {(() => {
                  const v = validationResults[item.id];
                  if (!item.orderHash) {
                    return (
                      <span
                        title="Missing order data — cannot purchase"
                        style={{
                          fontFamily: "var(--mono)", fontSize: 11,
                          color: "var(--red, #ff5c5c)", background: "rgba(255,92,92,0.1)",
                          border: "1px solid rgba(255,92,92,0.2)", borderRadius: 3,
                          padding: "3px 6px", flexShrink: 0, letterSpacing: "0.04em",
                        }}
                      >
                        NO ORDER
                      </span>
                    );
                  }
                  if (!v) return null;
                  const colors = {
                    green: { color: "var(--green, #2fd98b)", bg: "rgba(47,217,139,0.1)", border: "rgba(47,217,139,0.2)" },
                    yellow: { color: "var(--yellow, #f2c14e)", bg: "rgba(242,193,78,0.1)", border: "rgba(242,193,78,0.2)" },
                    red: { color: "var(--red, #ff5c5c)", bg: "rgba(255,92,92,0.1)", border: "rgba(255,92,92,0.2)" },
                  };
                  const c = colors[v.status] || colors.yellow;
                  const label = v.status === "green" ? "VALID" : v.status === "yellow" ? "WARN" : "FAIL";
                  const title = v.reason || (v.warnings?.length ? v.warnings.join("; ") : "");
                  return (
                    <span
                      title={title}
                      style={{
                        fontFamily: "var(--mono)", fontSize: 11,
                        color: c.color, background: c.bg,
                        border: `1px solid ${c.border}`, borderRadius: 3,
                        padding: "3px 6px", flexShrink: 0, letterSpacing: "0.04em",
                        cursor: title ? "help" : "default",
                      }}
                    >
                      {label}
                    </span>
                  );
                })()}

                {/* Remove button */}
                <button
                  onClick={() => onRemove(item.id)}
                  aria-label={`Remove ${item.name} from cart`}
                  disabled={buying}
                  style={{
                    fontFamily: "var(--mono)",
                    fontSize: 14,
                    color: "var(--text-dim)",
                    background: "none",
                    border: "none",
                    cursor: buying ? "not-allowed" : "pointer",
                    padding: "8px 10px",
                    minWidth: 40,
                    minHeight: 40,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    borderRadius: 3,
                    transition: "color 0.15s, background 0.15s",
                    flexShrink: 0,
                    opacity: buying ? 0.3 : 1,
                  }}
                  onMouseEnter={(e) => {
                    if (!buying) {
                      e.currentTarget.style.color = "var(--red, #ff5c5c)";
                      e.currentTarget.style.background = "rgba(255,92,92,0.08)";
                    }
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.color = "var(--text-dim)";
                    e.currentTarget.style.background = "none";
                  }}
                >
                  ✕
                </button>
              </div>
            ))
          )}
        </div>

        {/* Footer — summary + actions */}
        {cart.length > 0 && (
          <div style={{
            borderTop: "1px solid var(--border, #222)",
            padding: "16px 20px 20px",
          }}>
            {nothingPurchasable && (
              <div role="status" style={{
                fontFamily: "var(--mono)", fontSize: 12, lineHeight: 1.6,
                color: "var(--text-dim)", marginBottom: 12, letterSpacing: "0.02em",
              }}>
                Nothing in the cart can be bought right now: no item in it has a live listing.
              </div>
            )}

            {/* Summary */}
            {!nothingPurchasable && (
            <div style={{ marginBottom: 14 }}>
              <div style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: 6,
              }}>
                <span style={{
                  fontFamily: "var(--mono)",
                  fontSize: 11,
                  color: "var(--text-dim)",
                  letterSpacing: "0.08em",
                }}>
                  {cart.length} ITEM{cart.length !== 1 ? "S" : ""}
                  {itemsMissingOrder.length > 0 && (
                    <span style={{ color: "var(--red, #ff5c5c)", marginLeft: 6 }}>
                      ({itemsMissingOrder.length} NOT PURCHASABLE)
                    </span>
                  )}
                </span>
                <span style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "flex-end",
                  gap: 1,
                }}>
                  <span style={{
                    fontFamily: "var(--mono)",
                    fontSize: 14,
                    fontWeight: 700,
                    color: "var(--gold, #c6f432)",
                    display: "flex",
                    alignItems: "center",
                    gap: 3,
                  }}>
                    <Eth />
                    {totalPrice.toFixed(4)}
                  </span>
                  <Usd eth={totalPrice} size={10} />
                </span>
              </div>

              {/* Estimated gas cost */}
              {estimatedGas !== null && (
                <div style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: 4,
                }}>
                  <span style={{
                    fontFamily: "var(--mono)",
                    fontSize: 11,
                    color: "var(--text-dim)",
                    letterSpacing: "0.08em",
                  }}>
                    EST. GAS
                  </span>
                  <span style={{
                    fontFamily: "var(--mono)",
                    fontSize: 13,
                    color: "var(--text-dim)",
                    display: "flex",
                    alignItems: "center",
                    gap: 3,
                  }}>
                    ~<Eth />{estimatedGas.toFixed(4)}
                  </span>
                </div>
              )}

              {/* Total with gas */}
              {estimatedGas !== null && (
                <div style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: 4,
                  paddingTop: 4,
                  borderTop: "1px solid var(--border)",
                }}>
                  <span style={{
                    fontFamily: "var(--mono)",
                    fontSize: 11,
                    color: "var(--text-dim)",
                    letterSpacing: "0.08em",
                  }}>
                    TOTAL (INCL. GAS)
                  </span>
                  <span style={{
                    fontFamily: "var(--mono)",
                    fontSize: 13,
                    fontWeight: 700,
                    color: "var(--text, #eee)",
                    display: "flex",
                    alignItems: "center",
                    gap: 3,
                  }}>
                    <Eth />{(totalPrice + estimatedGas).toFixed(4)}
                  </span>
                </div>
              )}

              {/* Gas estimation shown above when available */}
            </div>
            )}

            {/* Stale price warning */}
            {staleItems.length > 0 && !buying && (
              <div style={{
                background: "rgba(242,193,78,0.08)",
                border: "1px solid rgba(242,193,78,0.2)",
                borderRadius: 4,
                padding: "8px 10px",
                marginBottom: 10,
                display: "flex",
                alignItems: "center",
                gap: 8,
              }}>
                <span style={{ fontSize: 14 }}>&#9888;</span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontFamily: "var(--mono)", fontSize: 11, color: "var(--yellow, #f2c14e)", letterSpacing: "0.04em" }}>
                    {staleItems.length} item{staleItems.length !== 1 ? "s" : ""} may have changed price
                  </div>
                </div>
                {onRefreshCart && (
                  <button
                    onClick={onRefreshCart}
                    style={{
                      fontFamily: "var(--mono)", fontSize: 11, color: "var(--naka-blue, #ffffff)",
                      background: "none", border: "1px solid var(--naka-blue, #ffffff)",
                      borderRadius: 3, padding: "6px 10px", minHeight: 36, cursor: "pointer",
                    }}
                  >
                    REFRESH
                  </button>
                )}
              </div>
            )}

            {/* Validating indicator */}
            {validating && (
              <div style={{
                fontFamily: "var(--mono)",
                fontSize: 12,
                color: "var(--naka-blue, #ffffff)",
                textAlign: "center",
                marginBottom: 10,
                letterSpacing: "0.04em",
              }}>
                Validating orders...
              </div>
            )}

            {/* Progress */}
            {buying && (
              <div style={{
                fontFamily: "var(--mono)",
                fontSize: 12,
                color: "var(--naka-blue, #ffffff)",
                textAlign: "center",
                marginBottom: 10,
                letterSpacing: "0.04em",
              }}>
                {progress.total > 0 ? `Buying ${progress.current}/${progress.total}...` : "Buying in one transaction..."}
              </div>
            )}

            {/* Confirmation step */}
            {confirming && !buying && (
              <div style={{
                background: "rgba(255,255,255,0.056)",
                border: "1px solid rgba(255,255,255,0.16)",
                borderRadius: 4,
                padding: "12px 14px",
                marginBottom: 12,
              }}>
                <div style={{
                  fontFamily: "var(--display)",
                  fontSize: 13,
                  fontWeight: 700,
                  color: "var(--gold, #c6f432)",
                  letterSpacing: "0.06em",
                  marginBottom: 8,
                }}>
                  CONFIRM PURCHASE
                </div>
                <div style={{
                  fontFamily: "var(--mono)",
                  fontSize: 12,
                  color: "var(--text, #eee)",
                  lineHeight: 1.6,
                  marginBottom: 4,
                }}>
                  {purchasableItems.length} item{purchasableItems.length !== 1 ? "s" : ""} for{" "}
                  <strong>{(() => {
                    // Exact from wei when every item has it, so the total is never read below what is paid.
                    const wei = listingsTotalWei(purchasableItems);
                    return wei != null ? shownEth(wei.toString()) : purchasableItems.reduce((s, i) => s + (i.price || 0), 0).toFixed(4);
                  })()} ETH</strong>
                </div>
                {estimatingGas && (
                  <div style={{
                    fontFamily: "var(--mono)",
                    fontSize: 11,
                    color: "var(--text-dim)",
                    marginBottom: 4,
                  }}>
                    Estimating gas...
                  </div>
                )}
                {estimatedGas !== null && (
                  <div style={{
                    fontFamily: "var(--mono)",
                    fontSize: 11,
                    color: "var(--text-dim)",
                    marginBottom: 4,
                  }}>
                    + ~{estimatedGas.toFixed(4)} ETH gas
                  </div>
                )}
                {seaportCount >= 2 && <OneTransactionTell openseaCount={seaportCount} itemCount={purchasableItems.length} />}
                <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                  <button
                    onClick={handleConfirmSweep}
                    disabled={buying}
                    style={{
                      flex: 1,
                      fontFamily: "var(--display)",
                      fontSize: 13,
                      fontWeight: 700,
                      letterSpacing: "0.06em",
                      color: "var(--bg, #000)",
                      background: "var(--gold, #c6f432)",
                      border: "none",
                      borderRadius: 4,
                      padding: "9px 0",
                      cursor: "pointer",
                      transition: "filter 0.15s",
                    }}
                    onMouseEnter={(e) => { e.currentTarget.style.filter = "brightness(1.1)"; }}
                    onMouseLeave={(e) => { e.currentTarget.style.filter = "none"; }}
                  >
                    CONFIRM
                  </button>
                  <button
                    onClick={handleCancelConfirm}
                    style={{
                      flex: 1,
                      fontFamily: "var(--mono)",
                      fontSize: 12,
                      letterSpacing: "0.06em",
                      color: "var(--text-dim)",
                      background: "none",
                      border: "1px solid var(--border, #222)",
                      borderRadius: 4,
                      padding: "9px 0",
                      cursor: "pointer",
                      transition: "color 0.15s, border-color 0.15s",
                    }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.color = "var(--text, #eee)";
                      e.currentTarget.style.borderColor = "var(--text-muted)";
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.color = "var(--text-dim)";
                      e.currentTarget.style.borderColor = "var(--border, #222)";
                    }}
                  >
                    CANCEL
                  </button>
                </div>
              </div>
            )}

            {/* Sweep All */}
            {!confirming && !nothingPurchasable && (
              <button
                onClick={handleSweepClick}
                disabled={buying || validating}
                style={{
                  width: "100%",
                  fontFamily: "var(--display)",
                  fontSize: 13,
                  fontWeight: 700,
                  letterSpacing: "0.06em",
                  color: "var(--bg, #000)",
                  background: (buying || validating)
                    ? "rgba(198,244,50,0.4)"
                    : "var(--gold, #c6f432)",
                  border: "none",
                  borderRadius: 4,
                  padding: "12px 0",
                  cursor: (buying || validating) ? "not-allowed" : "pointer",
                  transition: "background 0.2s, transform 0.1s",
                  marginBottom: 8,
                }}
                onMouseEnter={(e) => {
                  if (!buying && !validating) e.currentTarget.style.filter = "brightness(1.1)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.filter = "none";
                }}
                onMouseDown={(e) => {
                  if (!buying) e.currentTarget.style.transform = "scale(0.98)";
                }}
                onMouseUp={(e) => {
                  e.currentTarget.style.transform = "scale(1)";
                }}
              >
                {buying
                  ? (progress.total > 0 ? `BUYING ${progress.current}/${progress.total}...` : "BUYING...")
                  : validating
                    ? "VALIDATING..."
                    : wallet
                      ? "SWEEP ALL"
                      : "CONNECT WALLET"}
              </button>
            )}

            {/* Clear Cart — two-tap confirm (see confirmClear above) */}
            <button
              onClick={() => {
                if (confirmClear) {
                  onClear();
                  setConfirmClear(false);
                } else {
                  setConfirmClear(true);
                  setTimeout(() => setConfirmClear(false), 3500);
                }
              }}
              disabled={buying || confirming}
              style={{
                width: "100%",
                fontFamily: "var(--mono)",
                fontSize: 12,
                letterSpacing: "0.06em",
                color: confirmClear ? "var(--red, #ff5c5c)" : "var(--text-dim)",
                background: "none",
                border: confirmClear ? "1px solid rgba(255,92,92,0.4)" : "1px solid var(--border, #222)",
                borderRadius: 4,
                padding: "9px 0",
                cursor: (buying || confirming) ? "not-allowed" : "pointer",
                transition: "color 0.15s, border-color 0.15s",
                opacity: (buying || confirming) ? 0.4 : 1,
                marginTop: confirming ? 8 : 0,
              }}
              onMouseEnter={(e) => {
                if (!buying && !confirming && !confirmClear) {
                  e.currentTarget.style.color = "var(--red, #ff5c5c)";
                  e.currentTarget.style.borderColor = "rgba(255,92,92,0.25)";
                }
              }}
              onMouseLeave={(e) => {
                if (!confirmClear) {
                  e.currentTarget.style.color = "var(--text-dim)";
                  e.currentTarget.style.borderColor = "var(--border, #222)";
                }
              }}
            >
              {confirmClear ? "TAP AGAIN TO CLEAR" : "CLEAR CART"}
            </button>
          </div>
        )}
      </aside>
    </>
  );
}
