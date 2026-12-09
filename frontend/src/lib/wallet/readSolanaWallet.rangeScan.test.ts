// @vitest-environment node
// PDA derivation is realm-sensitive under jsdom (see cpswap/program.test.ts): a position record's
// address is a program address, so the board's range part is checked here, under node.
//
// PR #1454 review: the range part scanned the wallet's coins a second time on every board load.
// It now takes the board's one scan (readSolanaWallet.test.ts holds the sharing) and looks up a
// position record only for an account holding exactly one of its coin, under either program.
import { describe, it, expect } from 'vitest';
import { PublicKey } from '@solana/web3.js';
import type { SolanaRpc } from '../launcher/solana/curve/rpc';
import { readSolanaRangePositions } from './readSolanaWallet';
import { RANGE_PROGRAM_ID, derivePersonalPosition } from '../solana/clmm/program';
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from '../solana/lp/tokenSafety';

const key = (n: number) => new PublicKey(new Uint8Array(32).fill(n));
const OWNER = key(9).toBase58();

function tokenAccount(mint: PublicKey, amount: bigint, program: string, at: number) {
  const d = new Uint8Array(165);
  d.set(mint.toBytes(), 0);
  d.set(new PublicKey(OWNER).toBytes(), 32);
  new DataView(d.buffer).setBigUint64(64, amount, true);
  return { pubkey: key(at).toBase58(), account: { data: [Buffer.from(d).toString('base64'), 'base64'], owner: program, lamports: 2_039_280 } };
}

describe("the board's range part, from its one scan of the wallet", () => {
  it('looks up a position record for each coin held exactly one of, under either program, and only those', async () => {
    const [one, other, many] = [key(71), key(72), key(73)];
    const records: string[][] = [];
    const rpc: SolanaRpc = async (method, params) => {
      const p = params as unknown[];
      if (method === 'getTokenAccountsByOwner') {
        const program = (p[1] as { programId: string }).programId;
        return { value: program === TOKEN_PROGRAM ? [tokenAccount(one, 1n, TOKEN_PROGRAM, 41), tokenAccount(many, 5n, TOKEN_PROGRAM, 42)] : [tokenAccount(other, 1n, TOKEN_2022_PROGRAM, 43)] };
      }
      if (method === 'getMultipleAccounts') {
        records.push(p[0] as string[]);
        // No record at any of them: these coins are not positions.
        return { value: (p[0] as string[]).map(() => null) };
      }
      throw new Error(`unexpected ${method}`);
    };
    expect(await readSolanaRangePositions(OWNER, { rpc })).toEqual({ status: 'ok', rows: [] });
    expect(records).toEqual([[derivePersonalPosition(RANGE_PROGRAM_ID, other).toBase58(), derivePersonalPosition(RANGE_PROGRAM_ID, one).toBase58()]]);
  });
});
