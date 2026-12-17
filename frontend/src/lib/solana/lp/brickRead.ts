// Polyfill MUST load before any @solana/* import, the same rule as SolanaProviders.
import '../../solanaPolyfill';
import { PublicKey } from '@solana/web3.js';
import { browserRpc, type SolanaRpc } from '../../launcher/solana/curve/rpc';
import { deriveLpMint, LIVE_PROGRAM_ID } from '../cpswap/program';
import { decodeRpcAccount, decodeTokenAccount } from './accounts';
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from './mints';
import { lpFetch } from './readFetch';
import { noteResponse } from './rpcBudget';
import type { Brick } from '../../brick';

const toBase58 = (b: Uint8Array) => new PublicKey(b).toBase58();

/**
 * What `owner` holds of one pool share token, every account of it under either token program, in one
 * call. Throws on any answer it did not expect: another wallet's account, another token's, a program
 * that is not a token program, a list that is not there. Never evidence of "none" (law 8).
 */
export async function lpShareHeld(rpc: SolanaRpc, owner: string, lpMint: string): Promise<bigint> {
  const payload = await rpc('getTokenAccountsByOwner', [owner, { mint: lpMint }, { encoding: 'base64', commitment: 'confirmed' }]);
  const value = typeof payload === 'object' && payload !== null ? (payload as { value?: unknown }).value : undefined;
  if (!Array.isArray(value)) throw new Error('getTokenAccountsByOwner: the response carried no `value` list');
  let held = 0n;
  for (const item of value as unknown[]) {
    const o = (typeof item === 'object' && item !== null ? item : {}) as { pubkey?: unknown; account?: unknown };
    if (typeof o.pubkey !== 'string') throw new Error('getTokenAccountsByOwner: an entry carried no pubkey');
    const acc = decodeRpcAccount('getTokenAccountsByOwner', o.pubkey, o.account);
    if (acc.owner !== TOKEN_PROGRAM && acc.owner !== TOKEN_2022_PROGRAM) throw new Error('getTokenAccountsByOwner: an entry is not a token account');
    const t = decodeTokenAccount(acc.address, acc.data, toBase58);
    if (!t) throw new Error('getTokenAccountsByOwner: an entry is too short to be a token account');
    if (t.mint !== lpMint) throw new Error('getTokenAccountsByOwner: an entry is of another token');
    if (t.owner !== owner) throw new Error('getTokenAccountsByOwner: an entry belongs to another wallet');
    held += t.amount;
  }
  return held;
}

/**
 * The wallet's brick in a room pool's floor (island answer forty, §3 piece 2): lit with any share of that
 * pool, dark with none. The pool's share token is the pool program's own address for it (cp-swap's lp mint).
 */
export async function readBrick(
  owner: string,
  pool: string,
  over: { rpc?: SolanaRpc; programId?: PublicKey | null } = {},
): Promise<Brick> {
  const programId = over.programId === undefined ? LIVE_PROGRAM_ID : over.programId;
  if (!programId) throw new Error('this build names no pool program');
  const rpc = over.rpc ?? browserRpc(lpFetch({ what: 'the chain', onResponse: noteResponse }));
  const held = await lpShareHeld(rpc, owner, deriveLpMint(programId, new PublicKey(pool)).toBase58());
  return held > 0n ? 'lit' : 'dark';
}
