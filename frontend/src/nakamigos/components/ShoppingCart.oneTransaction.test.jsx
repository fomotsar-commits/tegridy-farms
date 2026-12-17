import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

// The cart buys every OpenSea listing in ONE transaction on any wallet (api.js
// fulfillSeaportOrdersBatch). After it, the cart holds only what is still worth
// buying: a bought item leaves, an item that sold to someone else first leaves
// (and the visitor is told they were not charged), and an item that could not be
// prepared stays so they can try again. Nothing is bought one by one.

vi.mock("../api", () => ({
  fulfillSeaportOrder: vi.fn(async () => ({ success: true, hash: "0xsingle" })),
  fulfillSeaportOrdersBatch: vi.fn(),
  getProvider: vi.fn(() => null), // no wallet RPC: the pre-check runs its free layer only
}));
vi.mock("../lib/orderbook", () => ({ fulfillNativeOrder: vi.fn(async () => ({ success: true, hash: "0xnative" })) }));
vi.mock("../lib/transactions", () => ({ recordTransaction: vi.fn() }));
vi.mock("../contexts/CollectionContext", () => ({
  useActiveCollection: () => ({ name: "Nakamigos", slug: "nakamigos", contract: "0xnaka" }),
}));
vi.mock("../contexts/WalletContext", () => ({ useWallet: () => ({ isWrongNetwork: false }) }));

import ShoppingCart from "./ShoppingCart.jsx";
import { fulfillSeaportOrder, fulfillSeaportOrdersBatch } from "../api";
import { recordTransaction } from "../lib/transactions";

vi.setConfig({ testTimeout: 30000 });

const nowSec = () => Math.floor(Date.now() / 1000);
const item = (id, price) => ({
  id, name: `#${id}`, price, orderHash: `0x${id}`, attributes: [],
  orderData: { parameters: { startTime: String(nowSec() - 3600), endTime: String(nowSec() + 86400) } },
});
const A = item("1", 0.1);
const B = item("2", 0.11);
const C = item("3", 0.12);

function renderCart(cart) {
  const onRemove = vi.fn();
  const addToast = vi.fn();
  render(
    <ShoppingCart cart={cart} listings={cart.map((i) => ({ tokenId: i.id, price: i.price }))} isOpen wallet="0xbuyer"
      onRemove={onRemove} onClear={vi.fn()} onClose={vi.fn()} onConnect={vi.fn()} addToast={addToast} onRefreshCart={vi.fn()} />,
  );
  return { onRemove, addToast };
}

async function checkout() {
  fireEvent.click(screen.getByRole("button", { name: "SWEEP ALL" }));
  fireEvent.click(await screen.findByRole("button", { name: "CONFIRM" }));
}

beforeEach(() => vi.clearAllMocks());

describe("the cart's one-transaction checkout", () => {
  it("hands every OpenSea item to one purchase and never buys one by one", async () => {
    fulfillSeaportOrdersBatch.mockImplementation(async (list) => ({ success: true, hash: "0xone", bought: list, missed: [] }));
    const { onRemove, addToast } = renderCart([A, B, C]);
    await checkout();
    await waitFor(() => expect(addToast).toHaveBeenCalledWith("Bought 3 items in one transaction", "success"));
    expect(fulfillSeaportOrdersBatch).toHaveBeenCalledTimes(1);
    expect(fulfillSeaportOrdersBatch.mock.calls[0][0].map((i) => i.id)).toEqual(["1", "2", "3"]);
    expect(fulfillSeaportOrder).not.toHaveBeenCalled();
    expect(onRemove.mock.calls.map(([id]) => id)).toEqual(["1", "2", "3"]);
    expect(recordTransaction.mock.calls.map(([t]) => [t.nft.id, t.hash])).toEqual([["1", "0xone"], ["2", "0xone"], ["3", "0xone"]]);
  });

  it("drops what sold elsewhere, keeps what could not be prepared, and says which is which", async () => {
    fulfillSeaportOrdersBatch.mockImplementation(async () => ({
      success: true, hash: "0xone", bought: [A],
      missed: [{ listing: B, reason: "Sold to someone else", gone: true }, { listing: C, reason: "Could not get fulfillment data from OpenSea", gone: false }],
    }));
    const { onRemove, addToast } = renderCart([A, B, C]);
    await checkout();
    await waitFor(() => expect(addToast).toHaveBeenCalledWith("Bought 1 item in one transaction", "success"));
    expect(onRemove.mock.calls.map(([id]) => id)).toEqual(["1", "2"]);
    // Skipped can mean sold, cancelled or timed out (OpenSea's go-ahead lasts 5 minutes): never "no longer for sale".
    expect(addToast).toHaveBeenCalledWith(
      "1 item was not bought (sold, cancelled or timed out) and came out of your cart. You were not charged for it.", "warning");
    expect(addToast).not.toHaveBeenCalledWith(expect.stringMatching(/no longer for sale|just sold/), expect.anything());
    expect(addToast).toHaveBeenCalledWith(expect.stringMatching(/1 item could not be bought and stayed in your cart/), "error");
    expect(recordTransaction).toHaveBeenCalledTimes(1);
  });

  it("says a purchase that failed on chain, even when another item was also missed", async () => {
    // What api.js returns when the one transaction reverts after one item could not be prepared.
    fulfillSeaportOrdersBatch.mockImplementation(async () => ({
      error: "failed", message: "The purchase failed on-chain. No NFT changed hands; only gas was spent.",
      bought: [], missed: [{ listing: C, reason: "Could not get fulfillment data from OpenSea", gone: false }], hashes: [],
    }));
    const { onRemove, addToast } = renderCart([A, B, C]);
    await checkout();
    await waitFor(() => expect(addToast).toHaveBeenCalledWith(
      "The purchase failed on-chain. No NFT changed hands; only gas was spent.", "error"));
    expect(addToast).toHaveBeenCalledWith(expect.stringMatching(/1 item could not be bought and stayed in your cart/), "error");
    expect(onRemove).not.toHaveBeenCalled();
    expect(fulfillSeaportOrder).not.toHaveBeenCalled();
  });

  it("says a list that could not be prepared once, item by item, and not again as a whole", async () => {
    fulfillSeaportOrdersBatch.mockImplementation(async () => ({
      error: "build-failed", message: "Could not get fulfillment data from OpenSea", bought: [],
      missed: [{ listing: A, reason: "Could not get fulfillment data from OpenSea", gone: false },
        { listing: B, reason: "Could not get fulfillment data from OpenSea", gone: false }],
    }));
    const { addToast } = renderCart([A, B]);
    await checkout();
    await waitFor(() => expect(addToast).toHaveBeenCalledWith(expect.stringMatching(/2 items could not be bought and stayed in your cart/), "error"));
    expect(addToast.mock.calls.filter(([, kind]) => kind === "error")).toHaveLength(1);
  });

  it("the review says it is one transaction and what happens when an item is gone", async () => {
    renderCart([A, B]);
    fireEvent.click(screen.getByRole("button", { name: "SWEEP ALL" }));
    await screen.findByRole("button", { name: "CONFIRM" });
    expect(screen.getByText("One transaction. If an item sells first, you are not charged for it.")).toBeInTheDocument();
    expect(screen.getByText(/lasts 5 minutes/)).toBeInTheDocument();
    expect(screen.getByText(/the purchase fails and only gas is spent/)).toBeInTheDocument();
  });

  it("a cancel in the wallet removes nothing", async () => {
    fulfillSeaportOrdersBatch.mockImplementation(async () => ({ error: "rejected", message: "Purchase cancelled", bought: [], missed: [] }));
    const { onRemove, addToast } = renderCart([A, B]);
    await checkout();
    await waitFor(() => expect(addToast).toHaveBeenCalledWith("Purchase cancelled", "info"));
    expect(onRemove).not.toHaveBeenCalled();
    expect(fulfillSeaportOrder).not.toHaveBeenCalled();
  });
});
