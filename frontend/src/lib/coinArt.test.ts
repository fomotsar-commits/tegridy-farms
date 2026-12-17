// Every coin is drawn with its own picture (owner, 2026-12-16: "notice how solana has its logo but bayla doesnt neither
// do any of the other coins"): ours when the site has it, else the one DEX Screener shows, always found by address.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUNGALOWS } from './bungalows';
import { ADA_ART, coinArt, evmCoinArt, type ArtNetwork } from './coinArt';
import { HYPEREVM_TOKENS, poolSide } from './chains/hyperEvm';
import { ISLAND_TOKENS, VENUE_COINS } from './solanaTokenList';
import { DEFAULT_TOKENS, defaultTokensFor, swapTokensFor, tokenArt } from './tokenList';

const BIG_BRAIN = 'J9zjM2nn4DBYpFy3qrReaUzY66g4EFMwLa61YSGCpump';
const APEMAN = '0xabAb3B0DB38f2303ACbCAB672905E41A18e396d8';
const file = (src: string) => resolve(__dirname, '../../public', `.${src}`);
/** What the proxy is asked to fetch. */
const asked = (src: string | null) => new URL(src!).searchParams.get('url');

describe('coinArt', () => {
  it('has a file of ours for every island coin, and it is the coin’s logo, not its room’s painting', () => {
    const rooms = BUNGALOWS.filter((b) => b.live && b.chain !== 'tbd' && b.address);
    expect(rooms.length).toBeGreaterThan(8);
    for (const b of rooms) {
      const art = coinArt(b.chain as ArtNetwork, b.address);
      expect(art, b.symbol).toMatch(/^\//);
      expect(existsSync(file(art!)), `${b.symbol}: ${art}`).toBe(true);
      if (b.symbol !== 'TOWELI') expect(art, b.symbol).toMatch(/^\/tokens\/coins\//);
    }
  });

  it('draws every coin the site lists from a file that is really there', () => {
    const listed = [...DEFAULT_TOKENS, ...defaultTokensFor(4663), ...swapTokensFor(8453)].map((t) => [t.symbol, t.logoURI] as const);
    const solana = [...VENUE_COINS, ...ISLAND_TOKENS].map((t) => [t.symbol, t.logoURI] as const);
    for (const [symbol, art] of [...listed, ...solana, ['ADA', ADA_ART] as const]) {
      expect(art, symbol).toMatch(/^\//);
      expect(existsSync(file(art!)), `${symbol}: ${art}`).toBe(true);
      expect(statSync(file(art!)).size, symbol).toBeGreaterThan(200);
    }
    for (const t of HYPEREVM_TOKENS) expect(existsSync(file(coinArt('hyperevm', poolSide(t))!)), t.symbol).toBe(true);
  });

  it('asks DEX Screener for any other coin, by its address, through the proxy the site allows', () => {
    expect(asked(coinArt('solana', BIG_BRAIN))).toBe(`https://dd.dexscreener.com/ds-data/tokens/solana/${BIG_BRAIN}.png?size=lg`);
    expect(asked(coinArt('ethereum', APEMAN))).toBe(`https://dd.dexscreener.com/ds-data/tokens/ethereum/${APEMAN.toLowerCase()}.png?size=lg`);
    const csp = readFileSync(resolve(__dirname, '../../vercel.json'), 'utf8').match(/img-src [^;]*/)![0];
    expect(csp.split(' ')).toContain(new URL(coinArt('solana', BIG_BRAIN)!).origin);
  });

  it('keeps one address on two networks apart', () => {
    expect(coinArt('ethereum', '0x3313338fe4bb2a166b81483bfcb2d4a6a1ebba8d')).not.toBe(coinArt('base', '0x3313338fe4bb2a166b81483bfcb2d4a6a1ebba8d'));
    expect(evmCoinArt(8453, '0x3313338Fe4bB2A166B81483bfCb2d4A6A1ebBa8D')).toBe('/tokens/coins/jbm.webp');
    expect(evmCoinArt(10, APEMAN)).toBeNull();
  });

  it.each([
    ['solana', ''],
    ['solana', null],
    ['solana', '../../x'],
    ['solana', `${BIG_BRAIN}&url=https://evil.example`],
    ['ethereum', '0x123'],
    ['ethereum', BIG_BRAIN],
    ['cardano', 'zz'],
  ] as const)('has none for what is not an address: %s %s', (network, address) => {
    expect(coinArt(network, address)).toBeNull();
  });

  it('tokenArt takes the row’s own picture first, then its address’s, on the form’s network', () => {
    expect(tokenArt({ address: APEMAN, logoURI: '/tokens/eth.png' }, 1)).toBe('/tokens/eth.png');
    expect(asked(tokenArt({ address: APEMAN, logoURI: '' }, 1))).toContain('/tokens/ethereum/');
    expect(asked(tokenArt({ address: APEMAN }, 8453))).toContain('/tokens/base/');
    expect(tokenArt(null, 1)).toBe('');
  });
});
