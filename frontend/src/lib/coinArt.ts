/**
 * Every coin's picture, by network and address, for the round disc it is drawn as (owner, 2026-12-16: "we need the
 * proper artwork for each token and if we dont have one for it pull the image that they have for their dexscreener").
 * By address, never by ticker: anyone can copy a ticker. A room keeps its own art (lib/bungalows.ts); this is the coin's.
 */
export type ArtNetwork = 'solana' | 'ethereum' | 'base' | 'robinhood' | 'hyperevm' | 'cardano';

/** The coins' own logos that this site serves itself (public/tokens). */
const OURS: Readonly<Record<string, string>> = {
  'solana:So11111111111111111111111111111111111111112': '/tokens/sol.svg',
  'solana:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v': '/tokens/usdc.png',
  'solana:Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB': '/tokens/usdt.png',
  'solana:7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump': '/tokens/coins/bayla.webp',
  'solana:4nV5gNwwP68zUDat26ySChREqVaQaLudfJBkSgEzpump': '/tokens/coins/bobo.webp',
  'solana:8zsZESzrGoYVi1dVH4QNWXJ2EfW4v287aEGNiDvQpump': '/tokens/coins/soy.webp',
  'solana:4XKGjKaKowFvL5sYwh2AKx72vj9iwC8MNvpL44E9pump': '/tokens/coins/brainlet.webp',
  'solana:5ad4puH6yDBoeCcrQfwV5s9bxvPnAeWDoYDj3uLyBS8k': '/tokens/coins/rizz.webp',
  // In our pools, and DEX Screener has no picture of it: this is the one Jupiter shows.
  'solana:5EXxJQ7cM7UmHiLbHWicT66RTtfM8AMqq4J3ibuhpump': '/tokens/coins/btrumpet.webp',
  'ethereum:0x420698cfdeddea6bc78d59bc17798113ad278f9d': '/art/bobowelie.jpg',
  'ethereum:0x6982508145454ce325ddbe47a25d4ec3d2311933': '/tokens/coins/pepe.webp',
  'base:0x279e7cff2dbc93ff1f5cae6cbd072f98d75987ca': '/art/bobowelie.jpg',
  'base:0xe3086852a4b125803c815a158249ae468a3254ca': '/tokens/coins/mfer.webp',
  'base:0x22af33fe49fd1fa80c7149773dde5890d3c76f3b': '/tokens/coins/bnkr.webp',
  'base:0x3ec2156d4c0a9cbdab4a016633b7bcf6a8d68ea2': '/tokens/coins/drb.webp',
  'base:0x3313338fe4bb2a166b81483bfcb2d4a6a1ebba8d': '/tokens/coins/jbm.webp',
  // RIZZ bridged to Base (lib/islandBasket.ts).
  'base:0x58d6e314755c2668f3d7358cc7a7a06c4314b238': '/tokens/coins/rizz.webp',
  'robinhood:0x5fc5360d0400a0fd4f2af552add042d716f1d168': '/tokens/coins/usdg.webp',
  'hyperevm:0x5555555555555555555555555555555555555555': '/tokens/coins/hype.webp',
  'hyperevm:0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb': '/tokens/coins/usdt0.webp',
  'hyperevm:0xb88339cb7199b77e23db6e890353e22632ba630f': '/tokens/usdc.png',
};

/** ADA has no address of its own. */
export const ADA_ART = '/tokens/coins/ada.webp';

const EVM = /^0x[0-9a-f]{40}$/;
/** What an address looks like on each network: nothing else is ever put in a picture's address. */
const SHAPE: Readonly<Record<ArtNetwork, RegExp>> = {
  solana: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
  ethereum: EVM,
  base: EVM,
  robinhood: EVM,
  hyperevm: EVM,
  // The policy id, then the coin's name, both in hex.
  cardano: /^[0-9a-f]{56,120}$/,
};

/**
 * Our own file, else the picture DEX Screener shows for that address, through the image proxy every other token
 * picture goes through (iconSrc in solanaTokenList.ts; img-src in vercel.json names it). DEX Screener may have none:
 * the disc then draws the coin's letter (components/pour/CoinFace.tsx). Null for an address that is not one.
 */
export function coinArt(network: ArtNetwork, address: string | null | undefined): string | null {
  // Solana addresses are read by letter case; the others are not.
  const at = network === 'solana' ? (address ?? '') : (address ?? '').toLowerCase();
  if (!SHAPE[network].test(at)) return null;
  const key = `${network}:${at}`;
  if (Object.prototype.hasOwnProperty.call(OURS, key)) return OURS[key]!;
  const theirs = `https://dd.dexscreener.com/ds-data/tokens/${network}/${at}.png?size=lg`;
  return `https://wsrv.nl/?url=${encodeURIComponent(theirs)}&w=160&h=160&fit=cover&output=webp`;
}

const NETWORK_OF: Readonly<Record<number, ArtNetwork>> = { 1: 'ethereum', 8453: 'base', 4663: 'robinhood', 999: 'hyperevm' };

/** The same for an EVM chain id; null on a chain the venue does not run on. */
export function evmCoinArt(chainId: number, address: string | null | undefined): string | null {
  const network = NETWORK_OF[chainId];
  return network ? coinArt(network, address) : null;
}
