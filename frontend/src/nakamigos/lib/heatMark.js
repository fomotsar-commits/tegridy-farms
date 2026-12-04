// The island's seven collections that count toward a wallet's heat (answer forty §7 E; the
// owner's yes to the words, 11-28). Named by chain and address as read on chain, never by
// name: a look-alike carries no mark. The island's own reading is what counts a piece.
export const HEAT_MARK = "Counts toward your heat.";

const EVM = new Set([
  "ethereum:0xa1de9f93c56c290c48849b1393b09eb616d55dbb", // GNSS Art
  "ethereum:0x6aa03f42c5366e2664c887eb2e90844ca00b92f3", // Jungle Bay Gold Cards
  "ethereum:0x9edaba801123866f25993914e389924744a07e89", // the memes by jungle bay x mfers artists
  "ethereum:0x2bcaad3cd618d0c0f87e153b3928e02bab757705", // RARE TOWELIE CARDS
  "base:0xb34bb1d81a4e5f9dca7360c3043ad50db2ea87f3", // Seeds from the Memetic Garden
  "base:0x36afee4fadc3b77ff5f1f9a040e264150afb979a", // Bojungles
]);
const SOLANA = new Set([
  "5csQYUGtJzUveFCKGRrnVCNZrPpkSAEZCZEsu9nBHuuK", // Junglets, the collection mint
]);

/** True only for one of the seven, by its chain and address. */
export function countsTowardHeat(collection) {
  if (!collection || typeof collection !== "object") return false;
  if (collection.chain === "solana") {
    const mint = collection.solana?.collectionMint;
    return typeof mint === "string" && SOLANA.has(mint);
  }
  const contract = collection.contract;
  return typeof contract === "string" && EVM.has(`${collection.chain}:${contract.toLowerCase()}`);
}
