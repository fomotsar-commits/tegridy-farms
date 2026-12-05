// A Base purchase whose receipt was not read may still be pending, with Buy usable again.
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const HASH = "0x" + "ab".repeat(32);
vi.mock("../../api", () => ({
  fulfillSeaportOrder: () => Promise.resolve({ error: "unconfirmed", hash: HASH, sentHash: HASH, message: "x" }),
}));

import BuyHere from "./BuyHere";
import { COLLECTIONS } from "../../constants";

describe("BuyHere: a purchase it couldn't confirm", () => {
  it("says what a resend risks while it is still pending", async () => {
    const listing = { tokenId: "181", priceWei: "84939999999999000", price: 0.084939999999999, orderHash: "0x" + "c".repeat(64) };
    render(<BuyHere collection={COLLECTIONS.bojungles} item={{ id: "181" }} listing={listing} listingsStatus="ready" wallet={"0x" + "a".repeat(40)} />);
    fireEvent.click(screen.getByRole("button", { name: /buy for/i }));
    expect(await screen.findByText(/couldn't confirm this purchase/i)).toBeInTheDocument();
    expect(document.body.textContent).toContain(
      "if it landed, the NFT is already yours. If your wallet or the explorer still shows it pending, don't send it again: speed it up or cancel it in your wallet.",
    );
  });
});
