// @vitest-environment node
// The claim panel's logic: which lists a wallet is in, what the chain says each claim can do,
// and the instructions a claim sends.
import { Keypair, PublicKey } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { ATA_PROGRAM, NATIVE_MINT, TOKEN_PROGRAM, USDC_MINT } from './constants.js';
import { claimIxs, claimStates, findClaims, monthWords, readPeriods, type FoundClaim, type Manifest } from './claims';
import { TAG, claimStatusPda, classicAta, distributorPda } from './jito.js';

const me = Keypair.generate().publicKey;
const dist = distributorPda(USDC_MINT, 42n).toBase58();
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const html = () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } });

const manifest: Manifest = {
  period: '2026-12',
  builtAt: 'x',
  funds: {
    stakers: {
      vault: 'v1',
      vaultIndex: 1,
      coins: [
        { mint: USDC_MINT, symbol: null, decimals: 6, held: '9', route: 'claim', why: null, amount: '9', wallets: 2, list: '2026-12/stakers-usdc.json', distributor: dist },
        { mint: NATIVE_MINT, symbol: 'SOL', decimals: 9, held: '9', route: 'claim', why: null, amount: '9', wallets: 1, list: '2026-12/stakers-sol.json', distributor: null },
        { mint: 'x', symbol: null, decimals: 6, held: '9', route: 'wait', why: 'n', amount: '0', wallets: 0 },
      ],
    },
    lps: { vault: 'v2', vaultIndex: 2, coins: [] },
  },
};
const site = (path: string) =>
  Promise.resolve(
    path === '/reward-funds/index.json'
      ? json({ periods: ['2026-12', 'junk', '2026-11'] })
      : path === '/reward-funds/2026-12/stakers-usdc.json'
        ? json({ mint: USDC_MINT, decimals: 6, claims: [{ claimant: me.toBase58(), amount: '7', proof: ['00'.repeat(32)] }, { claimant: 'someone', amount: '2', proof: [] }] })
        : html(),
  );

describe('finding a wallet\'s claims', () => {
  it('reads the months, skipping anything that is not one', async () => {
    expect(await readPeriods(site)).toEqual(['2026-12', '2026-11']);
    // Before the first month the index is served empty: no months.
    expect(await readPeriods(() => Promise.resolve(json({ periods: [] })))).toEqual([]);
    // A missing index comes back as the site's page, and a failed fetch throws: neither reads as "no months".
    expect(await readPeriods(() => Promise.resolve(html()))).toBeNull();
    expect(await readPeriods(() => Promise.reject(new Error('offline')))).toBeNull();
  });

  it('finds the wallet in a created list, and only there', async () => {
    const { found, unread } = await findClaims(me.toBase58(), [manifest], site);
    expect(unread).toBe(0);
    expect(found).toEqual([
      { key: `2026-12:stakers:${USDC_MINT}`, period: '2026-12', fund: 'stakers', mint: USDC_MINT, symbol: null, decimals: 6, amount: 7n, proof: ['00'.repeat(32)], distributor: dist },
    ]);
  });

  it('counts a list it could not read, instead of reading it as nothing for this wallet', async () => {
    const offline = (url: string) => (url === '/reward-funds/2026-12/stakers-usdc.json' ? Promise.reject(new Error('offline')) : site(url));
    const { found, unread } = await findClaims(me.toBase58(), [manifest], offline);
    expect(found).toEqual([]);
    expect(unread).toBe(1);
  });

  it('says it in words', () => {
    expect(monthWords('2026-12')).toBe('December 2026');
  });
});

describe('what the chain says a claim can do', () => {
  const claim: FoundClaim = { key: 'k', period: '2026-12', fund: 'stakers', mint: USDC_MINT, symbol: null, decimals: 6, amount: 7n, proof: [], distributor: dist };
  // A distributor account: tag, bump, version, root, mint, vault, max_total_claim, max_num_nodes,
  // total_amount_claimed, num_nodes_claimed, start, end, clawback, receiver, admin, clawed_back.
  const distributorData = (max: bigint, claimed: bigint, clawedBack: boolean) => {
    const b = Buffer.alloc(8 + 1 + 8 + 32 * 3 + 8 * 7 + 32 * 2 + 1);
    Buffer.from(TAG.distributorAccount, 'hex').copy(b, 0);
    new PublicKey(USDC_MINT).toBuffer().copy(b, 49);
    b.writeBigUInt64LE(max, 113);
    b.writeBigUInt64LE(claimed, 129);
    b[b.length - 1] = clawedBack ? 1 : 0;
    return new Uint8Array(b);
  };
  const vaultData = (amount: bigint) => {
    const b = Buffer.alloc(165);
    b.writeBigUInt64LE(amount, 64);
    return new Uint8Array(b);
  };
  const reader = (record: boolean, d: Uint8Array | null, v: Uint8Array | null) => ({
    getMultipleAccountsInfo: async (keys: PublicKey[]) => {
      expect(keys.map((k) => k.toBase58())).toEqual([claimStatusPda(me, dist).toBase58(), dist, classicAta(dist, USDC_MINT).toBase58()]);
      return [record ? { data: new Uint8Array(0) } : null, d ? { data: d } : null, v ? { data: v } : null];
    },
  });
  const state = async (r: ReturnType<typeof reader>) => (await claimStates(r, me.toBase58(), [claim])).get('k');

  it('ready once the list holds its coins', async () => {
    expect(await state(reader(false, distributorData(9n, 0n, false), vaultData(9n)))).toBe('ready');
  });
  it('waiting while the multisig has not moved the coins in', async () => {
    expect(await state(reader(false, distributorData(9n, 0n, false), vaultData(0n)))).toBe('waiting');
  });
  it('claimed once its record exists', async () => {
    expect(await state(reader(true, distributorData(9n, 7n, false), vaultData(2n)))).toBe('claimed');
  });
  it('expired once clawed back', async () => {
    expect(await state(reader(false, distributorData(9n, 0n, true), vaultData(0n)))).toBe('expired');
  });
  it('unread, never ready, when the chain did not answer', async () => {
    expect(await state({ getMultipleAccountsInfo: async () => Promise.reject(new Error('down')) } as never)).toBe('unread');
    expect(await state(reader(false, null, null))).toBe('unread');
  });
});

describe('the instructions a claim sends', () => {
  const claim = (mint: string): FoundClaim => ({ key: 'k', period: 'p', fund: 'lps', mint, symbol: null, decimals: 9, amount: 5n, proof: [], distributor: distributorPda(mint, 1n).toBase58() });
  it('makes the coin account if missing, then claims', () => {
    const ixs = claimIxs(claim(USDC_MINT), me, true);
    expect(ixs.map((i) => i.programId.toBase58())).toEqual([ATA_PROGRAM, 'mERKcfxMC5SqJn4Ld4BUris3WKZZ1ojjWJ3A3J5CKxv']);
    expect([...ixs[0].data]).toEqual([1]);
    expect(ixs[0].keys[1].pubkey.toBase58()).toBe(classicAta(me, USDC_MINT).toBase58());
  });
  it('unwraps SOL from an account the claim made, and leaves one the wallet already had', () => {
    const made = claimIxs(claim(NATIVE_MINT), me, false);
    expect(made.map((i) => i.programId.toBase58())).toEqual([ATA_PROGRAM, 'mERKcfxMC5SqJn4Ld4BUris3WKZZ1ojjWJ3A3J5CKxv', TOKEN_PROGRAM]);
    expect([...made[2].data]).toEqual([9]);
    expect(made[2].keys.map((k) => k.pubkey.toBase58())).toEqual([classicAta(me, NATIVE_MINT).toBase58(), me.toBase58(), me.toBase58()]);
    expect(claimIxs(claim(NATIVE_MINT), me, true).length).toBe(2);
  });
});
