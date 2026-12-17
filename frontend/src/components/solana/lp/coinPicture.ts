import { USDC_MINT, WSOL_MINT } from '../../../lib/solana/lp/mints';

/** The pictures this site ships for its own pairing coins. Any other coin is drawn by its first letter. */
const PICTURES: Readonly<Record<string, string>> = { [WSOL_MINT]: '/tokens/sol.svg', [USDC_MINT]: '/tokens/usdc.png' };

export const coinPicture = (mint: string): string | null => (Object.prototype.hasOwnProperty.call(PICTURES, mint) ? PICTURES[mint]! : null);
