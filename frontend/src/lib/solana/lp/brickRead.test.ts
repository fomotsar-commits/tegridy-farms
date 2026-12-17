// @vitest-environment node
//
// Island answer forty, §3 piece 2: Bayla's line says "Your brick in $COIN's floor is dark." only when it
// was read. One call: every token account the wallet holds of the room pool's share token (cp-swap's
// lp-mint address of that pool). Any share is a lit brick; none is a dark one. An answer the read did
// not expect is never evidence: it throws, and the line says nothing of the brick (law 8).
import { describe, expect, it, vi } from 'vitest';
import { PublicKey } from '@solana/web3.js';
import { lpShareHeld, readBrick } from './brickRead';
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from './mints';
import { deriveLpMint, REGISTERED_PROGRAM_ID } from '../cpswap/program';

const OWNER = 'Upmhw8i6RSLXoj4yGzq9ZYLXb4UzZMRm7BSX8BxCdEd';
const POOL = 'ErvzV1NMZmcfAqZtGH4AQhYAjn77nJEworKK1mYPz5w4';
const LP_MINT = deriveLpMint(REGISTERED_PROGRAM_ID, new PublicKey(POOL)).toBase58();
const OTHER = '6VHowW4pnD4WTGsXhqBp6yxGgC3EExVmYgebSrRNu2tY';

/** One token account as the RPC serves it at base64: mint, owner, amount, the rest zero. */
function entry(o: { mint?: string; owner?: string; amount?: bigint; program?: string; pubkey?: string } = {}) {
  const data = new Uint8Array(165);
  data.set(new PublicKey(o.mint ?? LP_MINT).toBytes(), 0);
  data.set(new PublicKey(o.owner ?? OWNER).toBytes(), 32);
  new DataView(data.buffer).setBigUint64(64, o.amount ?? 1_000n, true);
  return {
    pubkey: o.pubkey ?? new PublicKey(new Uint8Array(32).fill(7)).toBase58(),
    account: { data: [Buffer.from(data).toString('base64'), 'base64'], owner: o.program ?? TOKEN_PROGRAM, lamports: 2_039_280, executable: false, rentEpoch: 0 },
  };
}
const answer = (value: unknown[]) => vi.fn(async () => ({ context: { slot: 1 }, value }));

describe('lpShareHeld: what the wallet holds of one share token', () => {
  it('asks once, for that share token only, at confirmed', async () => {
    const rpc = answer([entry()]);
    expect(await lpShareHeld(rpc, OWNER, LP_MINT)).toBe(1_000n);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('getTokenAccountsByOwner', [OWNER, { mint: LP_MINT }, { encoding: 'base64', commitment: 'confirmed' }]);
  });

  it('adds every account of it, under either token program', async () => {
    const rpc = answer([entry({ amount: 5n }), entry({ amount: 7n, program: TOKEN_2022_PROGRAM, pubkey: OTHER })]);
    expect(await lpShareHeld(rpc, OWNER, LP_MINT)).toBe(12n);
  });

  it('no account, or an empty one: nothing held', async () => {
    expect(await lpShareHeld(answer([]), OWNER, LP_MINT)).toBe(0n);
    expect(await lpShareHeld(answer([entry({ amount: 0n })]), OWNER, LP_MINT)).toBe(0n);
  });

  it.each([
    ['another wallet’s account', [entry({ owner: OTHER })]],
    ['another token’s account', [entry({ mint: OTHER })]],
    ['an account of a program that is not a token program', [entry({ program: OTHER })]],
  ])('throws on %s: never evidence', async (_name, value) => {
    await expect(lpShareHeld(answer(value), OWNER, LP_MINT)).rejects.toThrow();
  });

  it('throws on an answer with no list', async () => {
    await expect(lpShareHeld(vi.fn(async () => ({ context: { slot: 1 } })), OWNER, LP_MINT)).rejects.toThrow();
    await expect(lpShareHeld(vi.fn(async () => null), OWNER, LP_MINT)).rejects.toThrow();
  });
});

describe('readBrick: lit or dark, for the room’s own pool', () => {
  it('a share in the pool: lit; none: dark', async () => {
    expect(await readBrick(OWNER, POOL, { rpc: answer([entry()]), programId: REGISTERED_PROGRAM_ID })).toBe('lit');
    expect(await readBrick(OWNER, POOL, { rpc: answer([]), programId: REGISTERED_PROGRAM_ID })).toBe('dark');
  });

  it('reads the share token of that pool, by the pool program’s own address rule', async () => {
    const rpc = answer([]);
    await readBrick(OWNER, POOL, { rpc, programId: REGISTERED_PROGRAM_ID });
    expect((rpc.mock.calls[0] as unknown as [string, unknown[]])[1][1]).toEqual({ mint: LP_MINT });
  });

  it('no pool program in this build: not read', async () => {
    await expect(readBrick(OWNER, POOL, { rpc: answer([]), programId: null })).rejects.toThrow();
  });
});
