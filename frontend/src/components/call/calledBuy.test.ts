// @vitest-environment node
// (node: web3.js cannot serialize a transaction under jsdom, whose Uint8Array is another realm's.)
// A buy through a call (THE CALL, the island's answer forty §2 and forty-one §3; the owner's word 11-28/29):
// the caller's heat and balance read as the buyer signs, the cut by tier only while they hold, Jupiter asked
// for the fee less the cut, and a route too long for the cut asked again for fewer accounts, then sent
// without it. The send itself is the swap page's, rule for rule (oneCoinSwap.ts sendJupiterLeg).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Keypair, PublicKey, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import type { JupiterQuote, SwapSimulation } from '../../lib/jupiter';
import type { CalledBuyDeps } from './calledBuy';

// The venue's production fee setup (solanaFeeGuardPlugin.ts holds a production build to it): the vault, 0.5%.
let CallCutLeftOut: typeof import('../../lib/jupiter').CallCutLeftOut;
let CALL_FEWER_ACCOUNTS: number;
let sendCalledBuy: typeof import('./calledBuy').sendCalledBuy;
beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv('VITE_SOLANA_FEE_ACCOUNT', 'GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd');
  vi.stubEnv('VITE_SOLANA_PLATFORM_FEE_BPS', '50');
  ({ CallCutLeftOut } = await import('../../lib/jupiter'));
  ({ CALL_FEWER_ACCOUNTS, sendCalledBuy } = await import('./calledBuy'));
});
afterEach(() => vi.unstubAllEnvs());

const SOL = 'So11111111111111111111111111111111111111112';
const COIN = 'J9zjM2nn4DBYpFy3qrReaUzY66g4EFMwLa61YSGCpump';
const USER = Keypair.generate().publicKey;
const CALLER = Keypair.generate().publicKey.toBase58();
const REF = Keypair.generate().publicKey.toBase58();
const SIG = '5'.repeat(88);
const TOTAL = 500_000_000n;

const quote = (over: Partial<JupiterQuote> = {}): JupiterQuote => ({
  inputMint: SOL, outputMint: COIN, inAmount: TOTAL.toString(), outAmount: '10000000000', otherAmountThreshold: '9900000000',
  swapMode: 'ExactIn', slippageBps: 100, priceImpactPct: '0.001', routePlan: [], platformFee: { amount: '1', feeBps: 50 }, ...over,
});
const TX_B64 = (() => {
  const msg = new TransactionMessage({ payerKey: USER, recentBlockhash: new PublicKey(new Uint8Array(32).fill(7)).toBase58(), instructions: [] }).compileToV0Message();
  return btoa(String.fromCharCode(...new VersionedTransaction(msg).serialize()));
})();
const OK: SwapSimulation = { ok: true, reason: null, jupiterIncorrectTokenProgram: false };

function deps(reads: { tier: string | null; holds: boolean | null } | 'throws' = { tier: 'Resident', holds: true }, over: Partial<CalledBuyDeps> = {}) {
  const d: CalledBuyDeps = {
    readCaller: vi.fn(async () => {
      if (reads === 'throws') throw new Error('down');
      return reads;
    }),
    getQuote: vi.fn(async (p) => quote({ inAmount: p.amount })),
    buildSwapTransaction: vi.fn(async () => TX_B64),
    simulateSwap: vi.fn(async () => OK),
    swapCarriesPlatformFee: vi.fn(() => true),
    holdsNow: vi.fn(() => false),
    hold: vi.fn(),
    stillHeld: vi.fn(() => true),
    release: vi.fn(),
    send: vi.fn(async () => SIG),
    rpc: {
      getLatestBlockhashAndContext: vi.fn(async () => Promise.reject(new Error('not read here'))),
      sendRawTransaction: vi.fn(async () => Promise.reject(new Error('not sent here'))),
      getBalance: vi.fn(async () => 1_000_000_000),
      simulateTransaction: vi.fn(async () => ({ context: { slot: 1 }, value: { err: null, logs: [], accounts: [{ lamports: 900_000_000, data: ['', 'base64'] }] } }) as never),
      getBlockHeight: vi.fn(async () => 1_000),
      getSignatureStatuses: vi.fn(),
      isBlockhashValid: vi.fn(async () => ({ context: { slot: 5 }, value: true })),
    } as never,
    confirm: vi.fn(async () => 'confirmed' as const),
    ...over,
  };
  return d;
}

const args = (user = USER.toBase58()) => ({
  call: { caller: CALLER, reference: REF },
  shown: quote(),
  outputMint: COIN,
  total: TOTAL,
  slippageBps: 100,
  user,
  priority: 'high' as const,
  uncheckedBefore: 0,
  words: '≈10,000 BIG BRAIN with 0.5 SOL',
});

const quoteAsk = (d: CalledBuyDeps, n = 0) => vi.mocked(d.getQuote).mock.calls[n]![0];
const buildAsk = (d: CalledBuyDeps, n = 0) => vi.mocked(d.buildSwapTransaction).mock.calls[n]![0];

describe('a caller who still holds is paid by tier, out of the buyer’s own amount', () => {
  it('a Resident: Jupiter asked for 40, the 0.5 SOL less the 0.0005 cut swapped, the cut to the caller with the call’s key', async () => {
    const d = deps();
    const r = await sendCalledBuy(d, args());
    expect(r.end.kind).toBe('sent');
    expect(r.cut).toEqual({ bps: 10, lamports: 500_000n });
    expect(r.why).toBe('paid');
    expect(quoteAsk(d)).toMatchObject({ inputMint: SOL, outputMint: COIN, amount: '499500000', call: { cutBps: 10 } });
    expect(quoteAsk(d).maxAccounts).toBeUndefined();
    expect(buildAsk(d).call).toEqual({ caller: CALLER, reference: REF, cutBps: 10, lamports: 500_000n });
  });

  it('an Elder 20, an Observer 8; a heat answer that could not be read pays the first-call 5', async () => {
    for (const [tier, bps] of [['Elder', 20], ['Observer', 8], [null, 5], ['Drifter', 5]] as const) {
      const d = deps({ tier, holds: true });
      const r = await sendCalledBuy(d, args());
      expect(r.cut?.bps).toBe(bps);
      expect(quoteAsk(d).call).toEqual({ cutBps: bps });
    }
  });

  it('reads the caller once, as the buyer signs', async () => {
    const d = deps();
    await sendCalledBuy(d, args());
    expect(d.readCaller).toHaveBeenCalledTimes(1);
  });
});

describe('no cut, the whole fee to the vault as on any buy', () => {
  for (const [name, reads, why] of [
    ['a caller who holds none now', { tier: 'Elder', holds: false }, 'sold'],
    ['a balance read that failed (never the first-call rate)', { tier: 'Elder', holds: null }, 'balance-unread'],
    ['both reads failed', 'throws', 'balance-unread'],
  ] as const) {
    it(name, async () => {
      const d = deps(reads);
      const r = await sendCalledBuy(d, args());
      expect(r.end.kind).toBe('sent');
      expect(r.cut).toBeNull();
      expect(r.why).toBe(why);
      expect(quoteAsk(d).amount).toBe(TOTAL.toString());
      expect(quoteAsk(d).call).toBeUndefined();
      expect(buildAsk(d).call).toBeUndefined();
    });
  }

  it('the buyer’s own call', async () => {
    const d = deps();
    const r = await sendCalledBuy(d, { ...args(), call: { caller: USER.toBase58(), reference: REF } });
    expect(r.cut).toBeNull();
    expect(r.why).toBe('own-call');
    expect(quoteAsk(d).call).toBeUndefined();
  });

  it('a pair that carries no venue fee', async () => {
    const d = deps(undefined, { swapCarriesPlatformFee: vi.fn(() => false) });
    const r = await sendCalledBuy(d, args());
    expect(r.cut).toBeNull();
    expect(r.why).toBe('no-fee');
  });
});

describe('a route too long for the cut', () => {
  it('is asked again with fewer accounts, and goes with the cut when that fits', async () => {
    const d = deps();
    vi.mocked(d.buildSwapTransaction).mockRejectedValueOnce(new CallCutLeftOut('too-long'));
    const r = await sendCalledBuy(d, args());
    expect(r.end.kind).toBe('sent');
    expect(r.cut).toEqual({ bps: 10, lamports: 500_000n });
    expect(quoteAsk(d, 1)).toMatchObject({ call: { cutBps: 10 }, maxAccounts: CALL_FEWER_ACCOUNTS });
    expect(buildAsk(d, 1).call).toBeDefined();
  });

  it('still too long: the buy goes without the cut, at the whole amount, and says why', async () => {
    const d = deps();
    vi.mocked(d.buildSwapTransaction).mockRejectedValueOnce(new CallCutLeftOut('too-long')).mockRejectedValueOnce(new CallCutLeftOut('too-long'));
    const r = await sendCalledBuy(d, args());
    expect(r.end.kind).toBe('sent');
    expect(r.cut).toBeNull();
    expect(r.why).toBe('too-long');
    expect(vi.mocked(d.getQuote).mock.calls).toHaveLength(3);
    expect(quoteAsk(d, 2).call).toBeUndefined();
    expect(quoteAsk(d, 2).amount).toBe(TOTAL.toString());
    expect(buildAsk(d, 2).call).toBeUndefined();
    expect(d.send).toHaveBeenCalledTimes(1);
  });

  it('any other failure is said, and nothing is tried again', async () => {
    const d = deps();
    vi.mocked(d.buildSwapTransaction).mockRejectedValueOnce(new Error('Jupiter built a transaction this site will not sign'));
    const r = await sendCalledBuy(d, args());
    expect(r.end.kind).toBe('not-sent');
    expect(d.getQuote).toHaveBeenCalledTimes(1);
    expect(d.send).not.toHaveBeenCalled();
  });

  // The review of #1418 (CodeRabbit): a shorter route that Jupiter cannot find is the same dead end as one too long.
  it('too long, and no route at fewer accounts: the buy goes without the cut', async () => {
    const { NoRouteError } = await import('../../lib/jupiter');
    const d = deps();
    vi.mocked(d.buildSwapTransaction).mockRejectedValueOnce(new CallCutLeftOut('too-long'));
    vi.mocked(d.getQuote).mockImplementation(async (p) => {
      if (p.maxAccounts !== undefined) throw new NoRouteError();
      return quote({ inAmount: p.amount });
    });
    const r = await sendCalledBuy(d, args());
    expect(r.end.kind).toBe('sent');
    expect(r.cut).toBeNull();
    expect(r.why).toBe('too-long');
    expect(quoteAsk(d, 2).call).toBeUndefined();
    expect(quoteAsk(d, 2).amount).toBe(TOTAL.toString());
  });

  it('no route at all, with no cut asked, is said as no route', async () => {
    const { NoRouteError } = await import('../../lib/jupiter');
    const d = deps({ tier: 'Resident', holds: false });
    vi.mocked(d.getQuote).mockRejectedValue(new NoRouteError());
    const r = await sendCalledBuy(d, args());
    expect(r.end.kind === 'not-sent' && r.end.title).toBe('No route');
    expect(d.getQuote).toHaveBeenCalledTimes(1);
  });
});

// The review of #1418 (CodeRabbit): when Jupiter's own program refuses the fee on a route (6014), the swap goes out with
// no fee only after the buyer sees figures that say so; the page learns it from here, as the swap page does.
describe('a route that takes no venue fee', () => {
  it('once known, the next press asks no cut on it: the buy goes as the figures say, with nobody paid', async () => {
    const d = deps();
    const r = await sendCalledBuy(d, { ...args(), noFee: true });
    expect(r.cut).toBeNull();
    expect(r.why).toBe('no-fee');
    expect(quoteAsk(d).call).toBeUndefined();
    expect(quoteAsk(d).amount).toBe(TOTAL.toString());
  });

  it('tells the page, so its next figures are the no-fee ones', async () => {
    const d = deps();
    const onNoFee = vi.fn();
    vi.mocked(d.simulateSwap).mockResolvedValueOnce({ ok: false, reason: '6014', jupiterIncorrectTokenProgram: true });
    vi.mocked(d.getQuote).mockImplementation(async (p) => quote({ inAmount: p.amount, ...(p.noPlatformFee ? { platformFee: null } : {}) }));
    const r = await sendCalledBuy(d, { ...args(), onNoFee });
    expect(onNoFee).toHaveBeenCalledWith(true);
    expect(r.end.kind === 'not-sent' && r.end.title).toBe('Quote changed');
  });
});
