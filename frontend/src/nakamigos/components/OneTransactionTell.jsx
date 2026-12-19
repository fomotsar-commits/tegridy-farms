import { Tell } from "../../components/ui/Tell";

// Said before two or more OpenSea listings are bought in one transaction (api.js
// fulfillSeaportOrdersBatch): on the cart's review and above the sweep button.
// Listings from our own order book are bought on their own, so a mixed purchase
// names how many go together.
export default function OneTransactionTell({ openseaCount, itemCount }) {
  const scope = openseaCount === itemCount ? "One transaction" : `One transaction for the ${openseaCount} OpenSea items`;
  return (
    <Tell short={`${scope}. If an item sells first, you are not charged for it.`} testId="one-transaction-tell">
      An item that sells first is skipped, and its ETH stays in your wallet. So is an item whose OpenSea
      go-ahead has run out: it lasts 5 minutes, so approve in your wallet before then. If a seller moves an
      item away before your purchase lands, or every item is skipped, the purchase fails and only gas is spent.
    </Tell>
  );
}
