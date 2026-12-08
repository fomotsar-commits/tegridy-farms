// What a press on a split says when it ends before its review. Web3-free, so the swap
// page's quiet endings (components/swap/quietSwap.ts) and the split's builder
// (launcher/solana/write/venueSwap.ts) read the same words.

export const SPLIT_ROUTE_COPY = {
  /** Read again at the press, the split no longer pays more than both single routes: the form shows the route that does. */
  noLongerBetter: 'Prices moved: splitting this swap no longer pays more than one route. Nothing was built.',
  /** Jupiter did not answer for its part: nothing was learned about the split, and asking again may work. */
  jupiterUnasked: "Jupiter's part of the split could not be prepared just now. Nothing was built.",
  /** Jupiter's part failed this site's checks: the same trade would build the same part, so it is not split again. */
  jupiterRefused: "Jupiter's part of the split failed this site's checks. Nothing was built, and this trade will not be split again.",
} as const;
