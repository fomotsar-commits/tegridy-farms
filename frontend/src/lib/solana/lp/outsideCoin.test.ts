// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { PublicKey } from '@solana/web3.js';
import { shortAddress } from './format';
import { RIZZ_MINT, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, USDC_MINT } from './mints';
import { choosePair, outsideRisk, pairingCoinOf, samePairingCoin } from './outsideCoin';
import { USDC_QUOTE, canPair, outsideSideOf, quoteCoin, quoteRank, QUOTE_COINS } from './quotes';
import { EXTENSION, TOKEN_2022_NATIVE_MINT, type MintFacts, type TokenSafety } from './tokenSafety';

// Keys that sort in a known order (by bytes): LOW < MID < HIGH.
const keyEnding = (b: number) => new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => (i === 31 ? b : 0))).toBase58();
const LOW = keyEnding(7);
const MID = keyEnding(8);
const HIGH = keyEnding(9);

function facts(o: Partial<MintFacts> = {}): MintFacts {
  return {
    program: 'spl-token',
    mintAuthority: null,
    freezeAuthority: null,
    supply: 1_000_000n,
    decimals: 6,
    isInitialized: true,
    extensions: [],
    metadataPointer: null,
    tokenMetadata: null,
    transferFee: null,
    ...o,
  };
}
function read(mint: string, o: { facts?: Partial<MintFacts>; symbol?: string | null; blocked?: string } = {}): TokenSafety {
  return {
    kind: 'read',
    mint,
    verdict: o.blocked ? 'blocked' : 'ok',
    blocks: o.blocked ? [{ code: 'not-a-mint', text: o.blocked } as never] : [],
    warnings: [],
    facts: facts(o.facts),
    name: null,
    symbol: o.symbol === undefined ? 'COIN' : o.symbol,
    metadataSource: 'none',
  };
}
const t2022 = { program: 'token-2022' as const };
const taxed = { program: 'token-2022' as const, extensions: [EXTENSION.TransferFeeConfig] };

describe('pairingCoinOf: a coin off the list, from its own mint', () => {
  it('is the listed row for a listed coin, whatever its mint read says', () => {
    expect(pairingCoinOf(read(USDC_MINT, { symbol: 'XYZ' }))).toEqual({ ok: true, coin: USDC_QUOTE });
  });

  it('is named by its own ticker, its short address when it has none, and carries no risk without authorities', () => {
    const r = pairingCoinOf(read(LOW, { symbol: 'WIF' }));
    expect(r).toEqual({ ok: true, coin: { mint: LOW, symbol: 'WIF', decimals: 6, native: false, program: TOKEN_PROGRAM, risk: null, outside: true } });
    const bare = pairingCoinOf(read(LOW, { symbol: null }));
    expect(bare.ok && bare.coin.symbol).toBe(shortAddress(LOW));
    const newer = pairingCoinOf(read(LOW, { facts: { ...t2022, decimals: 9 } }));
    expect(newer.ok && [newer.coin.program, newer.coin.decimals]).toEqual([TOKEN_2022_PROGRAM, 9]);
  });

  it('says a copy of a well-known name as one', () => {
    const r = pairingCoinOf(read(LOW, { symbol: 'USDC' }));
    expect(r.ok && r.coin.symbol).toBe('fake USDC');
  });

  it('carries what its freeze and mint authorities can do', () => {
    const r = pairingCoinOf(read(LOW, { symbol: 'WIF', facts: { freezeAuthority: MID, mintAuthority: HIGH } }));
    expect(r.ok && r.coin.risk).toBe(outsideRisk('WIF', { freezeAuthority: MID, mintAuthority: HIGH }));
    expect(r.ok && r.coin.risk).toContain(MID);
    expect(r.ok && r.coin.risk).toContain(HIGH);
  });

  it('is refused for a coin that keeps back part of every transfer, or uses any other odd extension', () => {
    const fee = pairingCoinOf(read(LOW, { symbol: 'TAX', facts: taxed }));
    expect(fee).toEqual({ ok: false, reason: expect.stringContaining('TAX keeps back part of every transfer') });
    const hook = pairingCoinOf(read(LOW, { facts: { ...t2022, extensions: [EXTENSION.TransferHook] } }));
    expect(hook.ok).toBe(false);
  });

  it('is refused for a coin not read, not there, SOL under the newer program, or blocked', () => {
    expect(pairingCoinOf({ kind: 'unread', mint: LOW, detail: 'timeout' }).ok).toBe(false);
    expect(pairingCoinOf({ kind: 'absent', mint: LOW }).ok).toBe(false);
    expect(pairingCoinOf(read(TOKEN_2022_NATIVE_MINT, { facts: t2022 }))).toEqual({ ok: false, reason: expect.stringContaining('Pair with SOL itself') });
    expect(pairingCoinOf(read(LOW, { blocked: 'It cannot be moved.' }))).toEqual({ ok: false, reason: 'It cannot be moved.' });
  });
});

describe('samePairingCoin', () => {
  const coin = (pairingCoinOf(read(LOW, { symbol: 'WIF', facts: { freezeAuthority: MID } })) as { ok: true; coin: ReturnType<typeof quoteCoin> & object }).coin;
  it('holds only when every field a builder sizes or says with matches', () => {
    expect(samePairingCoin(coin, { ...coin })).toBe(true);
    expect(samePairingCoin(coin, { ...coin, risk: null })).toBe(false);
    expect(samePairingCoin(coin, { ...coin, symbol: 'WIF2' })).toBe(false);
    expect(samePairingCoin(coin, { ...coin, decimals: 9 })).toBe(false);
    expect(samePairingCoin(coin, { ...coin, program: TOKEN_2022_PROGRAM })).toBe(false);
  });
});

describe('quotes.ts: the side rule for two coins off the list', () => {
  const classic = (mint: string) => ({ mint, program: TOKEN_PROGRAM });
  const newer = (mint: string) => ({ mint, program: TOKEN_2022_PROGRAM });

  it('prices the pool in the lower address, under one program', () => {
    expect(outsideSideOf(classic(HIGH), classic(LOW))).toEqual({ quoteMint: LOW, tokenMint: HIGH });
    expect(outsideSideOf(newer(LOW), newer(HIGH))).toEqual({ quoteMint: LOW, tokenMint: HIGH });
  });

  it('prices it in the classic coin when the lower address is under the newer program', () => {
    expect(outsideSideOf(newer(LOW), classic(HIGH))).toEqual({ quoteMint: HIGH, tokenMint: LOW });
    expect(outsideSideOf(classic(LOW), newer(HIGH))).toEqual({ quoteMint: LOW, tokenMint: HIGH });
  });

  it('reads no side for a listed coin, one mint twice, or a program it does not know', () => {
    expect(outsideSideOf(classic(USDC_MINT), classic(LOW))).toBeNull();
    expect(outsideSideOf(classic(LOW), classic(LOW))).toBeNull();
    expect(outsideSideOf({ mint: LOW, program: HIGH }, classic(MID))).toBeNull();
  });

  it('ranks any coin off the list after every listed one', () => {
    expect(quoteRank(USDC_MINT)).toBe(1);
    expect(quoteRank(LOW)).toBe(QUOTE_COINS.length);
  });

  it('lets a token pair with a coin off the list only on the side the rule gives it', () => {
    const low = (pairingCoinOf(read(LOW)) as { ok: true; coin: NonNullable<ReturnType<typeof quoteCoin>> }).coin;
    expect(canPair(HIGH, low, TOKEN_PROGRAM)).toBe(true);
    // Unknown program: never.
    expect(canPair(HIGH, low)).toBe(false);
    // The token is the lower address: the pool would be priced in the token, not in LOW.
    const high = (pairingCoinOf(read(HIGH)) as { ok: true; coin: NonNullable<ReturnType<typeof quoteCoin>> }).coin;
    expect(canPair(LOW, high, TOKEN_PROGRAM)).toBe(false);
    // A coin dressed as outside that is in fact listed: never.
    expect(canPair(HIGH, { ...USDC_QUOTE, outside: true }, TOKEN_PROGRAM)).toBe(false);
  });
});

describe('choosePair: which page opens a pool of this token and another coin', () => {
  it('opens here, in a listed coin, when that coin outranks the token', () => {
    expect(choosePair(read(HIGH), read(USDC_MINT))).toEqual({ kind: 'here', coin: USDC_QUOTE });
  });

  it('sends a listed token to the other coin’s page, where the listed coin is the pairing coin', () => {
    expect(choosePair(read(RIZZ_MINT), read(HIGH, { symbol: 'WIF' }))).toEqual({ kind: 'there', mint: HIGH, name: 'WIF' });
    // USDC's page and RIZZ: RIZZ ranks lower, so it is the token, on its own page.
    expect(choosePair(read(USDC_MINT), read(RIZZ_MINT))).toEqual({ kind: 'there', mint: RIZZ_MINT, name: 'RIZZ' });
  });

  it('opens here in a coin off the list when the side rule makes it the pairing coin', () => {
    const r = choosePair(read(HIGH), read(LOW, { symbol: 'WIF' }));
    expect(r.kind === 'here' && [r.coin.mint, r.coin.symbol, r.coin.outside]).toEqual([LOW, 'WIF', true]);
    // Under the newer program, the lower address loses to a classic coin.
    expect(choosePair(read(LOW, { facts: t2022 }), read(HIGH, { symbol: 'B' })).kind).toBe('here');
  });

  it('sends the visitor to the other coin’s page when this token would be the pairing coin', () => {
    expect(choosePair(read(LOW), read(HIGH, { symbol: 'WIF' }))).toEqual({ kind: 'there', mint: HIGH, name: 'WIF' });
    expect(choosePair(read(HIGH), read(LOW, { facts: t2022, symbol: null }))).toEqual({ kind: 'there', mint: LOW, name: shortAddress(LOW) });
  });

  it('refuses when the coin that would price the pool keeps back part of every transfer', () => {
    // Both under the newer program: LOW prices the pool, and LOW is taxed.
    const asCoin = choosePair(read(HIGH, { facts: t2022 }), read(LOW, { symbol: 'TAX', facts: taxed }));
    expect(asCoin).toEqual({ kind: 'no', reason: expect.stringContaining('TAX keeps back part of every transfer') });
    const asToken = choosePair(read(LOW, { symbol: 'TAX', facts: taxed }), read(HIGH, { facts: t2022 }));
    expect(asToken).toEqual({ kind: 'no', reason: expect.stringMatching(/^A pool of these two coins would be priced in this token\. TAX keeps back/) });
  });

  it('refuses the token itself, and a coin not read, not there or blocked', () => {
    expect(choosePair(read(HIGH), read(HIGH)).kind).toBe('no');
    expect(choosePair(read(HIGH), { kind: 'unread', mint: LOW, detail: 'x' }).kind).toBe('no');
    expect(choosePair(read(HIGH), { kind: 'absent', mint: LOW })).toEqual({ kind: 'no', reason: 'There is no token at that address.' });
    expect(choosePair(read(HIGH), read(LOW, { blocked: 'It cannot be moved.' }))).toEqual({ kind: 'no', reason: 'It cannot be moved.' });
    expect(choosePair(read(HIGH), read(TOKEN_2022_NATIVE_MINT, { facts: t2022 })).kind).toBe('no');
  });
});
