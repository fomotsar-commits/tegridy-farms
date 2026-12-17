import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

// The sweep queue is drawn from a listings snapshot, so its cheapest — most
// contested — rows go stale first. The queue must shed the invalidated items, say
// which ones, and sweep the rest in ONE transaction (api.js
// fulfillSeaportOrdersBatch, Seaport's fulfillAvailableAdvancedOrders).

vi.mock("../api", () => ({
  fulfillSeaportOrder: vi.fn(async () => ({ success: true, hash: "0xhash" })),
  // Two or more OpenSea listings are ONE transaction on every wallet; there is no
  // per-item fallback. This one buys whatever it is handed.
  fulfillSeaportOrdersBatch: vi.fn(async (list) => ({ success: true, hash: "0xone", bought: list, missed: [] })),
  getProvider: vi.fn(() => null), // no wallet RPC -> pre-flight runs Layer 1 only
}));
vi.mock("../lib/orderbook", () => ({ fulfillNativeOrder: vi.fn(async () => ({ success: true, hash: "0xnative" })) }));
vi.mock("../lib/transactions", () => ({ recordTransaction: vi.fn() }));
vi.mock("../contexts/CollectionContext", () => ({
  useActiveCollection: () => ({ name: "Nakamigos", slug: "nakamigos", contract: "0xnaka" }),
}));
vi.mock("../contexts/WalletContext", () => ({ useWallet: () => ({ isWrongNetwork: false }) }));

import SweepCalculator from "./SweepCalculator.jsx";
import { fulfillSeaportOrder, fulfillSeaportOrdersBatch } from "../api";

const nowSec = () => Math.floor(Date.now() / 1000);

const listing = (id, price, { endTime } = {}) => ({
  id,
  name: `#${id}`,
  price,
  orderHash: `0x${id}`,
  attributes: [],
  orderData: {
    parameters: {
      startTime: String(nowSec() - 3600),
      endTime: String(endTime ?? nowSec() + 86400),
    },
  },
});

function renderSweep(listings, addToast = vi.fn()) {
  render(
    <SweepCalculator
      stats={{ floor: 0.1 }}
      listings={listings}
      wallet="0xbuyer"
      onConnect={vi.fn()}
      addToast={addToast}
    />
  );
  return addToast;
}

beforeEach(() => vi.clearAllMocks());

describe("sweep pre-flight", () => {
  it("buys the live listings and never sends the expired one to the wallet", async () => {
    const listings = [
      listing(1, 0.10),
      listing(2, 0.11, { endTime: nowSec() - 60 }),
      listing(3, 0.12),
    ];
    const addToast = renderSweep(listings);

    fireEvent.click(screen.getByRole("button", { name: /^Sweep 3 Nakamigos/ }));

    await waitFor(() => expect(fulfillSeaportOrdersBatch).toHaveBeenCalledTimes(1));
    expect(fulfillSeaportOrdersBatch.mock.calls[0][0].map((n) => n.id)).toEqual([1, 3]);
    expect(fulfillSeaportOrder).not.toHaveBeenCalled();
    expect(addToast).toHaveBeenCalledWith(expect.stringMatching(/Skipping 1 listing/i), "warning");
    await waitFor(() => expect(addToast).toHaveBeenCalledWith(expect.stringMatching(/Swept 2 of 2/), "success"));
  });

  it("names what it skipped on screen, not only in a toast that scrolls away", async () => {
    renderSweep([listing(1, 0.10), listing(2, 0.11, { endTime: nowSec() - 60 })]);
    fireEvent.click(screen.getByRole("button", { name: /^Sweep 2 Nakamigos/ }));

    expect(await screen.findByText(/SKIPPED \(1\)/)).toBeInTheDocument();
    expect(screen.getByText(/#2 — .*expired/i)).toBeInTheDocument();
  });

  it("refuses the sweep outright when every queued listing is dead", async () => {
    const addToast = renderSweep([
      listing(1, 0.10, { endTime: nowSec() - 60 }),
      listing(2, 0.11, { endTime: nowSec() - 60 }),
    ]);
    fireEvent.click(screen.getByRole("button", { name: /^Sweep 2 Nakamigos/ }));

    await waitFor(() =>
      expect(addToast).toHaveBeenCalledWith(expect.stringMatching(/no longer fillable/i), "error")
    );
    expect(fulfillSeaportOrder).not.toHaveBeenCalled();
    expect(fulfillSeaportOrdersBatch).not.toHaveBeenCalled();
  });

  it("leaves an all-live queue completely intact", async () => {
    const addToast = renderSweep([listing(1, 0.10), listing(2, 0.11)]);
    fireEvent.click(screen.getByRole("button", { name: /^Sweep 2 Nakamigos/ }));

    await waitFor(() => expect(fulfillSeaportOrdersBatch).toHaveBeenCalledTimes(1));
    expect(fulfillSeaportOrdersBatch.mock.calls[0][0].map((n) => n.id)).toEqual([1, 2]);
    expect(screen.queryByText(/SKIPPED/)).toBeNull();
    expect(addToast).not.toHaveBeenCalledWith(expect.stringMatching(/Skipping/i), "warning");
  });
});

const NOT_BOUGHT = "was not bought (sold, cancelled or timed out). You were not charged for it.";

describe("what the sweep says when it stops or skips", () => {
  it("says a purchase that failed on chain, even when another item was also missed", async () => {
    fulfillSeaportOrdersBatch.mockImplementationOnce(async (list) => ({
      error: "failed", message: "The purchase failed on-chain. No NFT changed hands; only gas was spent.",
      bought: [], missed: [{ listing: list[2], reason: "Could not get fulfillment data from OpenSea", gone: false }], hashes: [],
    }));
    const addToast = renderSweep([listing(1, 0.10), listing(2, 0.11), listing(3, 0.12)]);
    fireEvent.click(screen.getByRole("button", { name: /^Sweep 3 Nakamigos/ }));
    await waitFor(() => expect(addToast).toHaveBeenCalledWith(
      "The purchase failed on-chain. No NFT changed hands; only gas was spent.", "error"));
    expect(addToast).not.toHaveBeenCalledWith(expect.stringMatching(/Nothing swept/), expect.anything());
  });

  it("does not follow 'not enough ETH' with 'those listings may already be gone'", async () => {
    fulfillSeaportOrdersBatch.mockImplementationOnce(async () => ({
      error: "insufficient", message: "Not enough ETH for these items and gas", bought: [], missed: [],
    }));
    const addToast = renderSweep([listing(1, 0.10), listing(2, 0.11)]);
    fireEvent.click(screen.getByRole("button", { name: /^Sweep 2 Nakamigos/ }));
    await waitFor(() => expect(addToast).toHaveBeenCalledWith("Not enough ETH for these items and gas", "error"));
    await waitFor(() => expect(screen.getByRole("button", { name: /^Sweep 2 Nakamigos/ })).toBeEnabled());
    expect(addToast).not.toHaveBeenCalledWith(expect.stringMatching(/Nothing swept/), expect.anything());
  });

  it("a lone item: a cancel or too little ETH is not followed by 'may already be gone'", async () => {
    for (const answer of [{ error: "rejected" }, { error: "insufficient", message: "Insufficient ETH balance" }]) {
      fulfillSeaportOrder.mockImplementationOnce(async () => answer);
      const addToast = renderSweep([listing(1, 0.10)]);
      fireEvent.click(screen.getByRole("button", { name: /^Sweep 1 Nakamigos/ }));
      await waitFor(() => expect(fulfillSeaportOrder).toHaveBeenCalled());
      await waitFor(() => expect(screen.getByRole("button", { name: /^Sweep 1 Nakamigos/ })).toBeEnabled());
      expect(addToast).not.toHaveBeenCalledWith(expect.stringMatching(/Nothing swept/), expect.anything());
      cleanup();
      vi.clearAllMocks();
    }
  });

  it("an item the batch skipped is not called sold, and says it was not charged", async () => {
    fulfillSeaportOrdersBatch.mockImplementationOnce(async (list) => ({
      success: true, hash: "0xone", bought: [list[0]],
      missed: [{ listing: list[1], reason: "Sold to someone else before your purchase landed. Its ETH stayed in your wallet.", gone: true }],
    }));
    renderSweep([listing(1, 0.10), listing(2, 0.11)]);
    fireEvent.click(screen.getByRole("button", { name: /^Sweep 2 Nakamigos/ }));
    expect(await screen.findByText(`#2 — ${NOT_BOUGHT}`)).toBeInTheDocument();
    expect(screen.queryByText(/just sold/)).toBeNull();
  });

  it("a lone item that can no longer be filled is not called sold either", async () => {
    fulfillSeaportOrder.mockImplementationOnce(async () => ({ error: "stale", message: "missing revert data" }));
    const addToast = renderSweep([listing(1, 0.10)]);
    fireEvent.click(screen.getByRole("button", { name: /^Sweep 1 Nakamigos/ }));
    expect(await screen.findByText(`#1 — ${NOT_BOUGHT}`)).toBeInTheDocument();
    expect(addToast).toHaveBeenCalledWith(`#1 ${NOT_BOUGHT}`, "warning");
    expect(addToast).not.toHaveBeenCalledWith(expect.stringMatching(/just sold/), expect.anything());
  });

  it("says above the button that it is one transaction and what happens when an item is gone", () => {
    renderSweep([listing(1, 0.10), listing(2, 0.11)]);
    expect(screen.getByText("One transaction. If an item sells first, you are not charged for it.")).toBeInTheDocument();
    expect(screen.getByText(/lasts 5 minutes/)).toBeInTheDocument();
  });

  it("a lone item says nothing about one transaction", () => {
    renderSweep([listing(1, 0.10)]);
    expect(screen.queryByText(/One transaction/)).toBeNull();
  });
});
