// What counts as a wallet address in an analytics event: one rule for the browser
// (src/lib/analytics.ts track()) and for the sink (api/analytics.js), so the page
// never sends what the server would refuse. PrivacyPage section 3: no event carries
// a wallet address. Plain .js because a Vercel function cannot import a .ts module.

const EVM_ADDRESS = /0x[a-fA-F0-9]{40}/;
// Whole value only: a long ordinary string with a 32-character run does not trip it.
const SOLANA_PUBKEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * True if any string anywhere in `value`, keys included, looks like a wallet address.
 * Bounded at depth 6: a hostile payload can nest without end.
 */
export function containsAddress(value, depth = 0) {
  if (depth > 6) return false;
  if (typeof value === "string") {
    return EVM_ADDRESS.test(value) || SOLANA_PUBKEY.test(value.trim());
  }
  if (Array.isArray(value)) return value.some((v) => containsAddress(v, depth + 1));
  if (value && typeof value === "object") {
    return (
      Object.keys(value).some((k) => containsAddress(k, depth + 1)) ||
      Object.values(value).some((v) => containsAddress(v, depth + 1))
    );
  }
  return false;
}
