// @vitest-environment node
// A buy through a call, settled from its own transaction: the venue's fee as its account received it, the caller's cut
// as the caller's lamports gained in the same transaction, and the line under the title the page's.
import { beforeEach, describe, expect, it } from 'vitest';
import { Keypair, PublicKey } from '@solana/web3.js';
import { settleSwapReceipt } from './receiptRead';
import { clearReceipt, lastReceipt, raiseReceipt, type Receipt } from '../receipt';

const SOL = 'So11111111111111111111111111111111111111112';
const COIN = 'J9zjM2nn4DBYpFy3qrReaUzY66g4EFMwLa61YSGCpump';
const FEE = 'GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd';
const BUYER = Keypair.generate().publicKey.toBase58();
const CALLER = Keypair.generate().publicKey.toBase58();
const SIG = '5'.repeat(88);

/** 0.5 SOL in: 0.4995 swapped, 40 points of it (0.001998) to the venue's account, 0.0005 to the caller. */
function calledTx(cut = 500_000) {
  const keys = [BUYER, Keypair.generate().publicKey.toBase58(), Keypair.generate().publicKey.toBase58(), CALLER];
  return {
    blockTime: 1,
    meta: {
      err: null,
      fee: 5_000,
      preBalances: [10_000_000_000, 2_039_280, 2_039_280, 1_000_000],
      postBalances: [10_000_000_000 - 500_000_000 - 5_000, 2_039_280, 2_039_280, 1_000_000 + cut],
      preTokenBalances: [
        { accountIndex: 1, mint: COIN, owner: BUYER, uiTokenAmount: { amount: '0', decimals: 6 } },
        { accountIndex: 2, mint: SOL, owner: FEE, uiTokenAmount: { amount: '10000000', decimals: 9 } },
      ],
      postTokenBalances: [
        { accountIndex: 1, mint: COIN, owner: BUYER, uiTokenAmount: { amount: '10000000000', decimals: 6 } },
        { accountIndex: 2, mint: SOL, owner: FEE, uiTokenAmount: { amount: String(10_000_000 + 1_998_000), decimals: 9 } },
      ],
      loadedAddresses: { writable: [], readonly: [] },
      logMessages: [],
    },
    transaction: { message: { staticAccountKeys: keys.map((k) => new PublicKey(k)) } },
  };
}

const raised = (): Receipt => ({
  signature: SIG, explorerUrl: '', wallet: BUYER, action: 'bought', coin: { symbol: 'BIG BRAIN', mint: COIN }, island: false,
  title: null, under: null, fee: { kind: 'reading' }, clock: null, holders: null, lps: null, call: { who: '@caller', why: 'paid', paid: null },
});
const ask = (why: 'paid' | 'sold' = 'paid') => ({
  wallet: BUYER, action: 'bought' as const, paid: { mint: SOL, symbol: 'SOL', decimals: 9 }, got: { mint: COIN, symbol: 'BIG BRAIN', decimals: 6, native: false },
  sent: 500_000_000n, route: { kind: 'site' as const, feeOwner: FEE }, coin: 'BIG BRAIN', call: { caller: CALLER, who: '@caller', why },
});

beforeEach(() => clearReceipt());

describe('a called buy’s card, from its transaction', () => {
  it('the fee in all, the caller’s part of it, and "through @caller’s call"', async () => {
    raiseReceipt(raised());
    await settleSwapReceipt({ getTransaction: async () => calledTx() } as never, SIG, ask());
    const r = lastReceipt()!;
    expect(r.under).toBe('0.5 SOL, through @caller’s call');
    expect(r.fee).toEqual({ kind: 'site', venue: '0.001998 SOL' });
    expect(r.call).toEqual({ who: '@caller', why: 'paid', paid: { fee: '0.002498', cut: '0.0005' } });
  });

  it('a buy that paid nobody: on the venue, and no cut read', async () => {
    raiseReceipt({ ...raised(), call: { who: '@caller', why: 'sold', paid: null } });
    await settleSwapReceipt({ getTransaction: async () => calledTx(0) } as never, SIG, ask('sold'));
    const r = lastReceipt()!;
    expect(r.under).toBe('0.5 SOL, on the venue');
    expect(r.call).toEqual({ who: '@caller', why: 'sold', paid: null });
  });

  it('a cut that was meant but reached nobody is never said as paid', async () => {
    raiseReceipt(raised());
    await settleSwapReceipt({ getTransaction: async () => calledTx(0) } as never, SIG, ask());
    expect(lastReceipt()!.call?.paid).toBeNull();
  });

  it('a buy with no call keeps the venue’s own line', async () => {
    raiseReceipt({ ...raised(), call: undefined });
    const { call: _drop, ...plain } = ask();
    void _drop;
    await settleSwapReceipt({ getTransaction: async () => calledTx(0) } as never, SIG, plain);
    expect(lastReceipt()!.under).toBe('for 0.5 SOL, on the venue');
    expect(lastReceipt()!.call).toBeUndefined();
  });
});
