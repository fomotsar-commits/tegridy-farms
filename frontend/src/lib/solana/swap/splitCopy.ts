// What a press on a split says when it ends before its review. Web3-free, so the swap
// page's quiet endings (components/swap/quietSwap.ts) and the split's builder
// (launcher/solana/write/venueSwap.ts) read the same words.

export const SPLIT_ROUTE_COPY = {
  /** Read again at the press, the split no longer pays more than both single routes: the form shows the route that does. */
  noLongerBetter: 'Prices moved: splitting this swap no longer pays more than one route. Nothing was built.',
  /** Jupiter did not answer for its part, or its answer failed this site's checks. */
  jupiterUnasked: "Jupiter's part of the split could not be prepared just now. Nothing was built.",
} as const;
