// The committed switch for swaps in our own pools, 'on' or 'off'. Plain JS so the
// aggregator proxy (api/aggregator.js) reads the same constant as the page
// (ownPoolSwapFlag.ts): while it is 'off', the page builds no split, and the proxy does
// not admit Jupiter's swap-instructions, which only a split asks for. One committed
// constant; no env changes it.

/** 'on' from the release that made the swap execute its own route (2026-10-06). */
export const OWN_POOL_SWAPS = 'on';
