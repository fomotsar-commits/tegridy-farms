// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { Keypair, PublicKey } from '@solana/web3.js';
import { TOKEN_2022_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token';
import { ANSWERS_READ, readAnswers, readBalance, readCallBuy, readSoldAt } from './callRead';

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const COIN = '7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump';
const LP = Keypair.generate().publicKey.toBase58();
const JUPITER = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
const T22 = TOKEN_2022_PROGRAM_ID.toBase58();
const key = () => Keypair.generate().publicKey.toBase58();
const CALLER = key();
const REF = key();
const SIG = '5'.repeat(88);

type Bal = { accountIndex: number; mint: string; owner: string; amount: bigint; decimals?: number; programId?: string };
const tb = (b: Bal) => ({ accountIndex: b.accountIndex, mint: b.mint, owner: b.owner, programId: b.programId, uiTokenAmount: { amount: b.amount.toString(), decimals: b.decimals ?? 6 } });
/** A confirmed transaction as getTransaction answers it: static keys, then the tables' (none here). */
function tx(o: { keys: string[]; pre: number[]; post: number[]; fee?: number; preT?: Bal[]; postT?: Bal[]; err?: unknown; time?: number | null }) {
  return {
    blockTime: o.time === undefined ? 1_760_000_000 : o.time,
    meta: { err: o.err ?? null, fee: o.fee ?? 5_000, preBalances: o.pre, postBalances: o.post, preTokenBalances: (o.preT ?? []).map(tb), postTokenBalances: (o.postT ?? []).map(tb), loadedAddresses: { writable: [], readonly: [] } },
    transaction: { message: { staticAccountKeys: o.keys.map((k) => new PublicKey(k)) } },
  };
}

/** A SOL buy of COIN by `wallet`: 0.5 SOL in, its coin account opened in the same transaction (rent 2,039,280). */
function buyTx(wallet: string, o: { opened?: boolean; got?: bigint; extra?: string[] } = {}) {
  const ata = key();
  const opened = o.opened ?? true;
  return tx({
    keys: [wallet, ata, ...(o.extra ?? []), JUPITER],
    pre: [10_000_000_000, opened ? 0 : 2_039_280, ...(o.extra ?? []).map(() => 1_000_000), 1],
    post: [10_000_000_000 - 500_000_000 - 5_000 - (opened ? 2_039_280 : 0), 2_039_280, ...(o.extra ?? []).map(() => 1_000_000), 1],
    preT: opened ? [] : [{ accountIndex: 1, mint: COIN, owner: wallet, amount: 10n, programId: T22 }],
    postT: [{ accountIndex: 1, mint: COIN, owner: wallet, amount: (opened ? 0n : 10n) + (o.got ?? 1_000_000_000n), programId: T22 }],
  });
}

describe('one buy, read by its signature: who called, what, when', () => {
  it('reads the wallet, the coin, the time, what was bought and the SOL it cost (the new account’s rent left out)', async () => {
    const t = buyTx(CALLER);
    const rpc = { getTransaction: vi.fn(async () => t) };
    const r = await readCallBuy(rpc as never, SIG);
    expect(r).toEqual({ kind: 'buy', buy: { signature: SIG, caller: CALLER, mint: COIN, at: 1_760_000_000, bought: 1_000_000_000n, decimals: 6, paid: 500_000_000n, account: t.transaction.message.staticAccountKeys[1]!.toBase58(), tokenProgram: T22 } });
    expect(rpc.getTransaction).toHaveBeenCalledWith(SIG, expect.objectContaining({ maxSupportedTransactionVersion: 0 }));
  });

  it('a buy into an account the wallet already had', async () => {
    const r = await readCallBuy({ getTransaction: async () => buyTx(CALLER, { opened: false }) } as never, SIG);
    expect(r.kind === 'buy' && r.buy.paid).toBe(500_000_000n);
    expect(r.kind === 'buy' && r.buy.bought).toBe(1_000_000_000n);
  });

  it('a sale is not a call', async () => {
    const w = key();
    const sale = tx({ keys: [w, key(), JUPITER], pre: [1_000_000_000, 2_039_280, 1], post: [1_400_000_000, 2_039_280, 1], preT: [{ accountIndex: 1, mint: COIN, owner: w, amount: 50n }], postT: [{ accountIndex: 1, mint: COIN, owner: w, amount: 0n }] });
    expect(await readCallBuy({ getTransaction: async () => sale } as never, SIG)).toEqual({ kind: 'not-a-buy' });
  });

  it('an add of liquidity (the coin spent, a share gained) is not a call', async () => {
    const w = key();
    const add = tx({
      keys: [w, key(), key(), JUPITER], pre: [1_000_000_000, 2_039_280, 0, 1], post: [800_000_000, 2_039_280, 2_039_280, 1],
      preT: [{ accountIndex: 1, mint: COIN, owner: w, amount: 50n }],
      postT: [{ accountIndex: 1, mint: COIN, owner: w, amount: 0n }, { accountIndex: 2, mint: LP, owner: w, amount: 7n }],
    });
    expect(await readCallBuy({ getTransaction: async () => add } as never, SIG)).toEqual({ kind: 'not-a-buy' });
  });

  it('a buy paid in USDC is a call, with no SOL price', async () => {
    const w = key();
    const t = tx({
      keys: [w, key(), key(), JUPITER], pre: [1_000_000_000, 2_039_280, 2_039_280, 1], post: [999_995_000, 2_039_280, 2_039_280, 1],
      preT: [{ accountIndex: 1, mint: USDC, owner: w, amount: 5_000_000n }, { accountIndex: 2, mint: COIN, owner: w, amount: 0n }],
      postT: [{ accountIndex: 1, mint: USDC, owner: w, amount: 0n }, { accountIndex: 2, mint: COIN, owner: w, amount: 9n }],
    });
    const r = await readCallBuy({ getTransaction: async () => t } as never, SIG);
    expect(r.kind === 'buy' && r.buy.paid).toBeNull();
    expect(r.kind === 'buy' && r.buy.mint).toBe(COIN);
  });

  it('a read refused, or a node that has not indexed it yet, is asked again before anything is said', async () => {
    const t = buyTx(CALLER);
    const flaky = vi.fn().mockRejectedValueOnce(new Error('429')).mockResolvedValueOnce(null).mockResolvedValueOnce(t);
    const r = await readCallBuy({ getTransaction: flaky } as never, SIG, [0, 0]);
    expect(r.kind).toBe('buy');
    expect(flaky).toHaveBeenCalledTimes(3);
    const down = vi.fn(async () => { throw new Error('429'); });
    expect(await readCallBuy({ getTransaction: down } as never, SIG, [0, 0])).toEqual({ kind: 'unread' });
    expect(down).toHaveBeenCalledTimes(3);
    const unknown = vi.fn(async () => null);
    expect(await readCallBuy({ getTransaction: unknown } as never, SIG, [0, 0])).toEqual({ kind: 'not-found' });
    expect(unknown).toHaveBeenCalledTimes(3);
  });

  it('a failed transaction is no call; one the chain does not know is not found; a read that failed is unread, never "not a call"', async () => {
    expect(await readCallBuy({ getTransaction: async () => ({ ...buyTx(CALLER), meta: { ...buyTx(CALLER).meta, err: { InstructionError: [0, 'x'] } } }) } as never, SIG)).toEqual({ kind: 'not-a-buy' });
    expect(await readCallBuy({ getTransaction: async () => null } as never, SIG, [0, 0])).toEqual({ kind: 'not-found' });
    expect(await readCallBuy({ getTransaction: async () => { throw new Error('429'); } } as never, SIG, [0, 0])).toEqual({ kind: 'unread' });
    expect(await readCallBuy({ getTransaction: async () => buyTx(CALLER) } as never, 'nope')).toEqual({ kind: 'not-found' });
  });
});

describe('the caller’s balance now: one read', () => {
  const account = (amount: bigint) => {
    const data = Buffer.alloc(165);
    data.writeBigUInt64LE(amount, 64);
    return { pubkey: new PublicKey(key()), account: { data, owner: TOKEN_2022_PROGRAM_ID, lamports: 1, executable: false } };
  };
  it('sums every account of the coin the wallet owns', async () => {
    const rpc = { getTokenAccountsByOwner: vi.fn(async () => ({ value: [account(5n), account(7n)] })) };
    expect(await readBalance(rpc as never, CALLER, COIN)).toBe(12n);
    expect(rpc.getTokenAccountsByOwner).toHaveBeenCalledWith(new PublicKey(CALLER), { mint: new PublicKey(COIN) }, expect.anything());
  });
  it('nothing held reads 0; a read that failed is null, never 0', async () => {
    expect(await readBalance({ getTokenAccountsByOwner: async () => ({ value: [] }) } as never, CALLER, COIN)).toBe(0n);
    expect(await readBalance({ getTokenAccountsByOwner: async () => { throw new Error('x'); } } as never, CALLER, COIN)).toBeNull();
    expect(await readBalance({ getTokenAccountsByOwner: async () => ({ value: [{ ...account(1n), account: { data: Buffer.alloc(10) } }] }) } as never, CALLER, COIN)).toBeNull();
  });
});

describe('the day a caller sold', () => {
  it('is the last time their coin account moved', async () => {
    expect(await readSoldAt({ getSignaturesForAddress: async () => [{ signature: 'x', blockTime: 1_760_500_000, err: null }] } as never, key())).toBe(1_760_500_000);
    expect(await readSoldAt({ getSignaturesForAddress: async () => [] } as never, key())).toBeNull();
    expect(await readSoldAt({ getSignaturesForAddress: async () => { throw new Error('x'); } } as never, key())).toBeNull();
  });
});

describe('the answers: every buy through the call, listed by the chain under the call’s key', () => {
  /** A buy through the call: the cut to the caller, the call's key a read-only account. */
  function answer(buyer: string, cut = 250_000) {
    const t = buyTx(buyer, { extra: [CALLER, REF] });
    t.meta.postBalances[2] = 1_000_000 + cut;
    t.meta.postBalances[0] -= cut;
    return t;
  }
  const holdingRpc = (answers: Record<string, ReturnType<typeof tx> | null>, held: Record<string, bigint>) => ({
    getSignaturesForAddress: vi.fn(async () => Object.keys(answers).map((signature) => ({ signature, err: null, blockTime: 1 }))),
    getTransaction: vi.fn(async (s: string) => answers[s] ?? null),
    getMultipleAccountsInfo: vi.fn(async (keys: PublicKey[]) => keys.map((k) => {
      const amount = held[k.toBase58()];
      if (amount === undefined) return null;
      const data = Buffer.alloc(165);
      data.writeBigUInt64LE(amount, 64);
      return { data, owner: TOKEN_2022_PROGRAM_ID, lamports: 1, executable: false };
    })),
  });
  const ata = (w: string) => getAssociatedTokenAddressSync(new PublicKey(COIN), new PublicKey(w), true, TOKEN_2022_PROGRAM_ID).toBase58();

  it('counts each wallet once, how many still hold, and what the caller was paid', async () => {
    const [a, b, c] = [key(), key(), key()];
    const rpc = holdingRpc({ s1: answer(a), s2: answer(b, 100_000), s3: answer(a), s4: answer(c) }, { [ata(a)]: 5n, [ata(b)]: 0n });
    const r = await readAnswers(rpc as never, { reference: REF, caller: CALLER, mint: COIN, tokenProgram: T22 });
    expect(r).toEqual({ bought: 3, holding: 1, paid: 850_000n, more: false });
    expect(rpc.getSignaturesForAddress).toHaveBeenCalledWith(new PublicKey(REF), expect.objectContaining({ limit: 100 }), 'confirmed');
  });

  it('a transaction under the key that is no buy through the call is not counted: a payment alone, another coin, the caller’s own', async () => {
    const a = key();
    const payOnly = tx({ keys: [a, CALLER, REF], pre: [1_000_000, 0, 0], post: [700_000, 295_000, 0] });
    const rpc = holdingRpc({ s1: payOnly, s2: answer(CALLER), s3: answer(key(), 0) }, {});
    expect(await readAnswers(rpc as never, { reference: REF, caller: CALLER, mint: COIN, tokenProgram: T22 })).toEqual({ bought: 0, holding: 0, paid: 0n, more: false });
  });

  it('reads the newest answers only, and says there are more', async () => {
    const answers: Record<string, ReturnType<typeof tx>> = {};
    for (let i = 0; i < ANSWERS_READ + 5; i++) answers[`s${i}`] = answer(key());
    const rpc = holdingRpc(answers, {});
    const r = await readAnswers(rpc as never, { reference: REF, caller: CALLER, mint: COIN, tokenProgram: T22 });
    expect(rpc.getTransaction).toHaveBeenCalledTimes(ANSWERS_READ);
    expect(r).toEqual({ bought: ANSWERS_READ, holding: 0, paid: BigInt(ANSWERS_READ) * 250_000n, more: true });
  });

  it('a read that failed is no count: the row says so, it never says nobody answered', async () => {
    const rpc = holdingRpc({ s1: answer(key()) }, {});
    rpc.getTransaction.mockRejectedValueOnce(new Error('429'));
    expect(await readAnswers(rpc as never, { reference: REF, caller: CALLER, mint: COIN, tokenProgram: T22 })).toBeNull();
    const down = { ...holdingRpc({}, {}), getSignaturesForAddress: async () => { throw new Error('x'); } };
    expect(await readAnswers(down as never, { reference: REF, caller: CALLER, mint: COIN, tokenProgram: T22 })).toBeNull();
  });

  it('who still holds is unread when the balances could not be read, or the coin’s program is unknown', async () => {
    const rpc = holdingRpc({ s1: answer(key()) }, {});
    rpc.getMultipleAccountsInfo.mockRejectedValueOnce(new Error('x'));
    expect(await readAnswers(rpc as never, { reference: REF, caller: CALLER, mint: COIN, tokenProgram: T22 })).toEqual({ bought: 1, holding: null, paid: 250_000n, more: false });
    expect(await readAnswers(holdingRpc({ s1: answer(key()) }, {}) as never, { reference: REF, caller: CALLER, mint: COIN, tokenProgram: null })).toEqual({ bought: 1, holding: null, paid: 250_000n, more: false });
  });
});
