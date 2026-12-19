import { CallCutLeftOut, NoRouteError, pickFeeMint, platformFeeBpsFor, type JupiterQuote, type SwapCall, type buildSwapTransaction, type getQuote } from '../../lib/jupiter';
import { callCut, callSplit, type CallCutWhy } from '../../lib/call/callMoney';
import { sendJupiterLeg, type JupiterLegArgs, type JupiterLegDeps, type JupiterLegEnd } from '../solana/lp/oneCoinSwap';

/**
 * A buy through a call (THE CALL, the island's answers forty §2 and forty-one §3; the owner's word
 * 2026-11-28/29): the swap page's Jupiter Buy, rule for rule (sendJupiterLeg), with the caller's cut.
 *
 * As the buyer signs, the caller is read once: their served tier and their balance of the coin. The
 * cut is their tier's points while they hold (callMoney.ts); a balance read that fails pays nothing, a
 * heat read that fails pays the first-call 5. The cut comes out of the buyer's amount, Jupiter is asked
 * for 50 less it, and the build adds the transfer. A route that does not fit one transaction with the cut
 * is asked again for fewer accounts; still too long, the buy goes without the cut, and the card says so.
 * A call's buy goes through Jupiter: our own pools carry no cut (the owner, 11-28).
 */

const SOL = 'So11111111111111111111111111111111111111112';

/** The route's accounts Jupiter is asked to stay under when the cut did not fit (its own default is 64). */
export const CALL_FEWER_ACCOUNTS = 40;

export interface CalledBuyDeps extends Omit<JupiterLegDeps, 'getQuote' | 'buildSwapTransaction' | 'ownPoolWins'> {
  getQuote(p: Parameters<typeof getQuote>[0]): Promise<JupiterQuote>;
  buildSwapTransaction(p: Parameters<typeof buildSwapTransaction>[0]): Promise<string>;
  /** Read as the buyer signs: the caller's served tier word (null: not read) and whether they hold the coin now (null: not read). */
  readCaller(): Promise<{ tier: string | null; holds: boolean | null }>;
}

export interface CalledBuyArgs extends Omit<JupiterLegArgs, 'inputMint' | 'amount'> {
  call: { caller: string; reference: string };
  /** What the buyer pays, in lamports: the cut comes out of it. */
  total: bigint;
  /** This route takes no venue fee (learned on an earlier press): no cut is asked. */
  noFee?: boolean;
}

export interface CalledBuyEnd {
  end: JupiterLegEnd;
  /** The cut the transaction that went out carries; null when it carries none. */
  cut: { bps: number; lamports: bigint } | null;
  why: CallCutWhy;
}

export async function sendCalledBuy(d: CalledBuyDeps, a: CalledBuyArgs): Promise<CalledBuyEnd> {
  const reads = await d.readCaller().catch(() => ({ tier: null, holds: null }));
  const coin = a.outputMint;
  const decided = callCut({
    buyer: a.user,
    caller: a.call.caller,
    holds: reads.holds,
    tier: reads.tier,
    venueBps: !a.noFee && d.swapCarriesPlatformFee(SOL, coin) ? platformFeeBpsFor(SOL, coin) : 0,
    payMint: SOL,
    coinMint: coin,
    feeMint: pickFeeMint(SOL, coin),
  });
  let why: CallCutWhy = decided.why;
  // With the cut, then with the cut and fewer accounts, then without it: `null` is the buy with no cut.
  const tries: (number | undefined | null)[] = decided.bps > 0 ? [undefined, CALL_FEWER_ACCOUNTS, null] : [null];
  let end: JupiterLegEnd = { kind: 'not-sent', title: 'Not sent', message: 'Nothing was sent.' };
  for (const fewer of tries) {
    const split = fewer === null ? { cut: 0n, swapped: a.total } : callSplit(a.total, decided.bps);
    const call: SwapCall | undefined = split.cut > 0n ? { caller: a.call.caller, reference: a.call.reference, cutBps: decided.bps, lamports: split.cut } : undefined;
    let leftOut: CallCutWhy | null = null;
    const leg: JupiterLegDeps = {
      ...d,
      // The no-fee retry (jupiterFeeRetry.ts) carries no fee, so no cut: it is asked and built plain.
      getQuote: async (p) => {
        try {
          return await d.getQuote({ ...p, ...(call && !p.noPlatformFee ? { call: { cutBps: call.cutBps } } : {}), ...(call && fewer !== undefined && fewer !== null ? { maxAccounts: fewer } : {}) });
        } catch (e) {
          // No shorter route, after the full one did not fit with the cut: the same dead end, so the buy goes without it.
          if (e instanceof NoRouteError && call && typeof fewer === 'number') leftOut = 'too-long';
          throw e;
        }
      },
      buildSwapTransaction: async (p) => {
        try {
          return await d.buildSwapTransaction({ ...p, ...(call && !p.noPlatformFee ? { call } : {}) });
        } catch (e) {
          if (e instanceof CallCutLeftOut) leftOut = e.why;
          throw e;
        }
      },
      ownPoolWins: async () => false,
    };
    end = await sendJupiterLeg(leg, { ...a, inputMint: SOL, amount: split.swapped.toString() });
    if (leftOut !== null && end.kind === 'not-sent') {
      why = leftOut;
      continue;
    }
    const carried = call && end.kind === 'sent' && !end.feeWaived ? call : null;
    if (call && !carried && end.kind === 'sent') why = 'no-fee';
    return { end, cut: carried ? { bps: carried.cutBps, lamports: carried.lamports } : null, why };
  }
  return { end, cut: null, why };
}
