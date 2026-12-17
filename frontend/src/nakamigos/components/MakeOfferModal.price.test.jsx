import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { CollectionProvider } from "../contexts/CollectionContext";

// OpenSea takes a bid to 4 decimals under 0.1 WETH, 3 under 1 WETH and 2 from 1
// WETH up (lib/seaportOffer.js bidPriceRefusal), so the price field keeps no more,
// says why when it drops a digit, and passes the typed decimal on as it is: what
// the bidder reads on the button is exactly what is signed. The overcommitment
// warning counts each live bid whole (offerWei), not one item of it.

const WALLET = "0x" + "a".repeat(40);
const h = vi.hoisted(() => ({ createItemOffer: null, myOffers: [] }));

vi.mock("../api-offers", () => ({
  createItemOffer: (...a) => h.createItemOffer(...a),
  createTraitOffer: vi.fn(),
  createCollectionOffer: vi.fn(),
  fetchMyOffers: vi.fn(async () => h.myOffers),
}));
vi.mock("../lib/weth", () => ({
  getWethBalance: vi.fn(async () => 10n ** 17n),
  getEthBalance: vi.fn(async () => 0n),
  formatEth: (v) => (Number(v) / 1e18).toFixed(4),
}));
vi.mock("../contexts/WalletContext", () => ({
  useWalletState: () => ({ isWrongNetwork: false }),
  useWalletActions: () => ({ switchChain: vi.fn() }),
}));

let MakeOfferModal;
beforeEach(async () => {
  h.createItemOffer = vi.fn(async () => ({ success: true }));
  h.myOffers = [];
  ({ default: MakeOfferModal } = await import("./MakeOfferModal"));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

function renderModal(addToast = vi.fn()) {
  render(
    <CollectionProvider slug="junglebay">
      <MakeOfferModal nft={{ id: "7", name: "#7" }} onClose={() => {}} wallet={WALLET} addToast={addToast} />
    </CollectionProvider>,
  );
  return { addToast };
}

describe("the bid price field", () => {
  it("keeps the decimals OpenSea takes at that price, says why, and the typed decimal is what the bid is made at", async () => {
    renderModal();
    const input = screen.getByLabelText(/offer price/i);
    fireEvent.change(input, { target: { value: "0.0123456789" } });
    expect(input.value).toBe("0.0123");
    expect(screen.getByText("Under 0.1 WETH, OpenSea takes at most 4 decimals.")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "0.12345" } });
    expect(input.value).toBe("0.123");
    fireEvent.change(input, { target: { value: "1.2345" } });
    expect(input.value).toBe("1.23");
    expect(screen.getByText("From 1 WETH up, OpenSea takes at most 2 decimals.")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "1.2" } });
    expect(screen.queryByText(/OpenSea takes at most/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /place 1\.2 weth/i }));
    await waitFor(() => expect(h.createItemOffer).toHaveBeenCalledTimes(1));
    expect(h.createItemOffer.mock.calls[0][0].priceEth).toBe("1.2");
  });

  it("a post OpenSea never answered is not called rejected: it may be live", async () => {
    const said = "OpenSea did not confirm this offer. It may be live: check your offers on OpenSea before making it again.";
    h.createItemOffer = vi.fn(async () => ({ error: "post-unconfirmed", message: said }));
    const { addToast } = renderModal();
    fireEvent.change(screen.getByLabelText(/offer price/i), { target: { value: "0.05" } });
    fireEvent.click(screen.getByRole("button", { name: /place 0\.05 weth/i }));
    await waitFor(() => expect(addToast).toHaveBeenCalledWith(said, "warning", expect.objectContaining({ duration: 30_000 })));
    expect(addToast).not.toHaveBeenCalledWith(expect.stringMatching(/rejected/i), expect.anything());
  });

  it("counts every live bid whole in the overcommitment warning", async () => {
    // One live bid for 3 items at 0.04 each: 0.12 WETH can be pulled, not 0.04.
    h.myOffers = [{ priceWei: "40000000000000000", offerWei: "120000000000000000" }];
    renderModal();
    fireEvent.change(screen.getByLabelText(/offer price/i), { target: { value: "0.05" } });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/active offers \(0\.1200 WETH\)/);
  });
});
