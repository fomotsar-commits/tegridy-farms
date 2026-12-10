// A wallet's claims from the public reward funds: found in the monthly lists the site serves
// (public/reward-funds/, written by scripts/reward-funds-build.mjs and -payout.mjs), checked
// against the chain, and claimed with Jito's own new_claim.
//
// A list is only offered once the chain says it holds its coins: before the multisig's 48 h
// lock has run, a list exists but is empty, and a claim would fail. Every claim is the
// wallet's own transaction; it pays the claim record's rent (about 0.0014 SOL) and, the first
// time it holds a coin, that coin's account.
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import { ATA_PROGRAM, NATIVE_MINT, TOKEN_PROGRAM } from './constants.js';
import { claimStatusPda, classicAta, decodeDistributor, newClaimIx } from './jito.js';

export const REWARDS_BASE = '/reward-funds';
/** How many months back the claim panel looks. A list is clawed back after about six. */
export const MONTHS_LOOKED_AT = 8;

export type FundId = 'stakers' | 'lps';

export interface ManifestCoin {
  mint: string;
  symbol: string | null;
  decimals: number;
  held: string;
  route: 'claim' | 'ladder' | 'wait';
  why: string | null;
  amount: string;
  wallets: number;
  root?: string;
  list?: string;
  distributor?: string | null;
  clawbackStartTs?: number;
}

export interface Manifest {
  period: string;
  builtAt: string;
  paidOut?: string;
  funds: Record<FundId, { vault: string; vaultIndex: number; coins: ManifestCoin[] }>;
}

interface ListFile {
  distributor?: string;
  mint: string;
  decimals: number;
  claims: { claimant: string; amount: string; proof: string[] }[];
}

export interface FoundClaim {
  key: string;
  period: string;
  fund: FundId;
  mint: string;
  symbol: string | null;
  decimals: number;
  amount: bigint;
  proof: string[];
  distributor: string;
}

export type ClaimState = 'ready' | 'claimed' | 'waiting' | 'expired' | 'unread';

type Fetch = (url: string) => Promise<Response>;

/** JSON from the site, or null for anything that is not JSON (the SPA answers a missing file with its HTML page). */
async function getJson<T>(fetchImpl: Fetch, path: string): Promise<T | null> {
  const r = await fetchImpl(`${REWARDS_BASE}/${path}`);
  if (!r.ok || !(r.headers.get('content-type') ?? '').includes('json')) return null;
  try {
    return (await r.json()) as T;
  } catch {
    return null;
  }
}

/**
 * The months with lists, newest first; [] before the first. null when the index could not be read:
 * the site always serves it, so "no months" must come from reading it, never from a failed read.
 */
export async function readPeriods(fetchImpl: Fetch = fetch): Promise<string[] | null> {
  const index = await getJson<{ periods?: unknown }>(fetchImpl, 'index.json').catch(() => null);
  if (!index || !Array.isArray(index.periods)) return null;
  return index.periods.filter((p): p is string => typeof p === 'string' && /^\d{4}-\d{2}$/.test(p)).slice(0, MONTHS_LOOKED_AT);
}

export const readManifest = (period: string, fetchImpl: Fetch = fetch) => getJson<Manifest>(fetchImpl, `${period}/manifest.json`);

/**
 * Every claim `wallet` has in the given months' lists that exist on chain, and how many lists could
 * not be read: a list that failed to load is never taken as "nothing for this wallet".
 */
export async function findClaims(wallet: string, manifests: readonly Manifest[], fetchImpl: Fetch = fetch): Promise<{ found: FoundClaim[]; unread: number }> {
  const found: FoundClaim[] = [];
  let unread = 0;
  for (const m of manifests) {
    for (const fund of ['stakers', 'lps'] as const) {
      for (const coin of m.funds?.[fund]?.coins ?? []) {
        if (coin.route !== 'claim' || !coin.list || !coin.distributor) continue;
        const list = await getJson<ListFile>(fetchImpl, coin.list).catch(() => null);
        if (!list || !Array.isArray(list.claims)) {
          unread++;
          continue;
        }
        const mine = list.claims.find((c) => c.claimant === wallet);
        if (!mine) continue;
        found.push({
          key: `${m.period}:${fund}:${coin.mint}`,
          period: m.period,
          fund,
          mint: coin.mint,
          symbol: coin.symbol,
          decimals: coin.decimals,
          amount: BigInt(mine.amount),
          proof: mine.proof,
          distributor: coin.distributor,
        });
      }
    }
  }
  return { found, unread };
}

export interface AccountsReader {
  getMultipleAccountsInfo(keys: PublicKey[], commitment?: 'confirmed'): Promise<({ data: Uint8Array } | null)[]>;
}

/** A classic token account's amount (bytes 64..72), or null. */
const tokenAmount = (a: { data: Uint8Array } | null) =>
  a && a.data.length >= 72 ? new DataView(a.data.buffer, a.data.byteOffset + 64, 8).getBigUint64(0, true) : null;

/**
 * What each claim can do now: 'claimed' (its record exists), 'expired' (clawed back),
 * 'waiting' (the list does not hold its coins yet), 'ready', or 'unread'.
 */
export async function claimStates(conn: AccountsReader, wallet: string, claims: readonly FoundClaim[]): Promise<Map<string, ClaimState>> {
  const out = new Map<string, ClaimState>();
  if (!claims.length) return out;
  const keys = claims.flatMap((c) => [claimStatusPda(wallet, c.distributor), new PublicKey(c.distributor), classicAta(c.distributor, c.mint)]);
  let infos: ({ data: Uint8Array } | null)[];
  try {
    infos = [];
    for (let i = 0; i < keys.length; i += 99) infos.push(...(await conn.getMultipleAccountsInfo(keys.slice(i, i + 99), 'confirmed')));
  } catch {
    for (const c of claims) out.set(c.key, 'unread');
    return out;
  }
  claims.forEach((c, i) => {
    const [record = null, distAcct = null, vault = null] = infos.slice(i * 3, i * 3 + 3);
    if (record) return out.set(c.key, 'claimed');
    if (!distAcct) return out.set(c.key, 'unread');
    try {
      const d = decodeDistributor(distAcct.data);
      if (d.clawedBack) return out.set(c.key, 'expired');
      const held = tokenAmount(vault);
      if (held === null) return out.set(c.key, 'unread');
      out.set(c.key, held + d.totalAmountClaimed >= d.maxTotalClaim && held >= c.amount ? 'ready' : 'waiting');
    } catch {
      out.set(c.key, 'unread');
    }
  });
  return out;
}

/** The associated token program's CreateIdempotent: the wallet's account for `mint`, made if missing. */
function createAtaIdempotentIx(payer: PublicKey, owner: PublicKey, mint: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ATA_PROGRAM),
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: classicAta(owner, mint), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(TOKEN_PROGRAM), isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}

/** The Token program's CloseAccount: wrapped SOL back to plain SOL in the wallet. */
function closeAccountIx(account: PublicKey, owner: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(TOKEN_PROGRAM),
    keys: [
      { pubkey: account, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
    data: Buffer.from([9]),
  });
}

/**
 * One claim's instructions: the wallet's account for the coin (made if missing), Jito's
 * new_claim, and for SOL, the wrapped SOL unwrapped again, but only from an account this
 * claim made, so wrapped SOL the wallet already kept stays as it was.
 */
export function claimIxs(c: FoundClaim, wallet: PublicKey, walletHadAccount: boolean): TransactionInstruction[] {
  const mint = new PublicKey(c.mint);
  const ixs = [createAtaIdempotentIx(wallet, wallet, mint), newClaimIx({ distributor: c.distributor, mint: c.mint, claimant: wallet, amount: c.amount, proof: c.proof })];
  if (c.mint === NATIVE_MINT && !walletHadAccount) ixs.push(closeAccountIx(classicAta(wallet, mint), wallet));
  return ixs;
}

/** "December 2026" for "2026-12". */
export function monthWords(period: string): string {
  const [y = 1970, m = 1] = period.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}
