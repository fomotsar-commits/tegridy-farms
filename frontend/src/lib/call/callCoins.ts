/**
 * The coins a buy of which is no call: the venue's majors (SOL, the two dollar coins, staked SOL), bought at the smaller
 * majors fee, never the 50 points a cut comes out of. Equal to jupiter.ts MAJOR_MINTS (callCoins.test.ts); kept here so
 * the share (lib/momentShare.ts) stays out of the Solana chunk.
 */
export const NO_CALL_MINTS: ReadonlySet<string> = new Set([
  'So11111111111111111111111111111111111111112',
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn',
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',
  'bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1',
  '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm',
]);

/** A buy of this coin may be a call. */
export const callableCoin = (mint: string): boolean => !NO_CALL_MINTS.has(mint);
