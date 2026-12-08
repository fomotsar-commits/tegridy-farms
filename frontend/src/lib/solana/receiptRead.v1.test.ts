// @vitest-environment node
// A split swap is a version 1 transaction, which web3.js cannot read: its receipt is read
// through kit (as the send path's log read is), into the same figures.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Keypair, SystemProgram } from '@solana/web3.js';
import { createSolanaRpc } from '@solana/kit';
import { assembleV1 } from '../launcher/solana/write/v1';
import { RECEIPT_WORDS } from '../arrival';
import { settleReceipt } from '../receipt';
import { readTx, receivedIn, settleSwapReceipt, type Coin } from './receiptRead';

const kitAnswer = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@solana/kit', async (actual) => ({
  ...(await actual<typeof import('@solana/kit')>()),
  createSolanaRpc: vi.fn(() => ({ getTransaction: () => ({ send: async () => kitAnswer.current }) })),
}));
vi.mock('../receipt', async (actual) => ({ ...(await actual<typeof import('../receipt')>()), settleReceipt: vi.fn() }));

const WALLET = Keypair.generate().publicKey;
const WSOL = 'So11111111111111111111111111111111111111112';
const SOL: Coin = { mint: WSOL, symbol: 'SOL', decimals: 9 };
const BAYLA: Coin = { mint: '7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump', symbol: 'BAYLA', decimals: 6 };
const SIGNATURE = '5'.repeat(88);
const START = 1_000_000_000n;
const FEE = 5_000n;
const PROCEEDS = 250_000_000n;

/** The split sale's wire, version 1, paid for by the wallet. */
const wire = assembleV1(WALLET, Keypair.generate().publicKey.toBase58(), 1, { computeUnitLimit: 400_000, loadedAccountsDataSizeLimit: 1 << 20, priorityFeeLamports: 0n }, [
  SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: Keypair.generate().publicKey, lamports: 1 }),
]);
/** What the node answers through kit: bigints, and the transaction as base64. */
const v1Answer = {
  meta: { err: null, fee: FEE, logMessages: [], preBalances: [START], postBalances: [START - FEE + PROCEEDS], preTokenBalances: [], postTokenBalances: [] },
  transaction: [Buffer.from(wire).toString('base64'), 'base64'],
};
/** web3.js's read, which refuses a version 1 transaction as the node does. */
const web3Refusing = () => ({
  rpcEndpoint: 'http://localhost:8899',
  getTransaction: vi.fn(async () => {
    throw new Error('failed to get transaction: Transaction version (1) is not supported by the requesting client');
  }),
});

beforeEach(() => {
  kitAnswer.current = v1Answer;
  vi.mocked(createSolanaRpc).mockClear();
  vi.mocked(settleReceipt).mockClear();
});

describe('a version 1 transaction’s receipt', () => {
  it('is read through kit when web3.js refuses it: the payer and what it received', async () => {
    const tx = await readTx(web3Refusing(), SIGNATURE, []);
    expect(tx?.transaction.message.staticAccountKeys[0]?.toBase58()).toBe(WALLET.toBase58());
    expect(receivedIn(tx!, WALLET.toBase58(), { mint: WSOL, native: true })).toBe(PROCEEDS);
  });

  it('a split sale’s card says what was sold and for how much SOL', async () => {
    const sold = 2_000_000n * 10n ** 6n;
    const route = { kind: 'split' as const, pool: Keypair.generate().publicKey.toBase58(), rates: { protocolFeeRate: 0n, fundFeeRate: 0n }, feeOwner: null };
    // The default waits: kit answers at once, so none of them is waited.
    await settleSwapReceipt(web3Refusing(), SIGNATURE, { wallet: WALLET.toBase58(), action: 'sold', paid: BAYLA, got: { ...SOL, native: true }, sent: sold, route, coin: 'BAYLA' });
    expect(settleReceipt).toHaveBeenCalledOnce();
    expect(vi.mocked(settleReceipt).mock.calls[0]![1]).toMatchObject({ title: RECEIPT_WORDS.sold('2,000,000', 'BAYLA'), under: RECEIPT_WORDS.boughtFor('0.25', 'SOL') });
  });

  it('an older transaction is read by web3.js as before, without kit', async () => {
    const legacy = { meta: { ...v1Answer.meta, fee: Number(FEE), preBalances: [Number(START)], postBalances: [Number(START - FEE + PROCEEDS)] }, transaction: { message: { staticAccountKeys: [WALLET] } } };
    const rpc = { rpcEndpoint: 'http://localhost:8899', getTransaction: vi.fn(async () => legacy) };
    const tx = await readTx(rpc as unknown as Parameters<typeof readTx>[0], SIGNATURE, []);
    expect(receivedIn(tx!, WALLET.toBase58(), { mint: WSOL, native: true })).toBe(PROCEEDS);
    expect(createSolanaRpc).not.toHaveBeenCalled();
  });

  it('a reader must say its endpoint: without it a split could not be read', async () => {
    const getTransaction = vi.fn(async () => null);
    // @ts-expect-error -- no rpcEndpoint: a type error, not a receipt that says it could not be read
    expect(await readTx({ getTransaction }, SIGNATURE, [])).toBeNull();
  });

  it('a node with no answer yet gives no transaction, never an empty one', async () => {
    kitAnswer.current = null;
    expect(await readTx(web3Refusing(), SIGNATURE, [])).toBeNull();
    expect(createSolanaRpc).toHaveBeenCalledOnce();
  });
});
