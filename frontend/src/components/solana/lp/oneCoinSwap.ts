import { PublicKey, VersionedTransaction, type Connection } from '@solana/web3.js';
import { fromBaseUnits, NoRouteError, quoteHasPlatformFee, type JupiterQuote, type PriorityLevel } from '../../../lib/jupiter';
import type { NoteBlockhash } from '../../../lib/solana/blockhashWindow';
import { NOT_TEST_RUN_COPY, prepareJupiterSwap, refusalWhy, refusedSaid, type FeeRetryDeps } from '../../../lib/solana/swap/jupiterFeeRetry';
import { OWN_ROUTE_COPY } from '../../../lib/solana/swap/ownPoolRoute';
import { CHECK_KEEPS_FAILING, HELD_NOT_SENT, nothingSentCopy } from '../../../lib/solana/swap/walletCopy';
import { sendWalletSwap, type WalletSwapDeps } from '../../../lib/solana/swap/walletSwapSend';
import { DEFAULT_SLIPPAGE_BPS, fractionToBps } from '../curve/uiFormat';

/**
 * Step 1 of "Add with one coin" when Jupiter pays more: the swap page's Buy press, rule
 * for rule (pages/SolanaSwapPage.tsx handleSwap). A fresh quote held to the one reviewed;
 * our own pool takes the trade if it now pays at least as much; build and test run with
 * the one no-fee retry (jupiterFeeRetry.ts), sent only when its site fee, or none, is what
 * the review said; a note this wallet holds stops it right
 * before the wallet; the note is written on the signature, or with none for a lost answer.
 */

/** The swap page's wait for a Jupiter swap (SPEC_S3). */
export const SWAP_CONFIRM_TIMEOUT_MS = 90_000;

export interface JupiterLegDeps extends FeeRetryDeps {
  /** Does our own pool, read again now, pay at least `out` for this swap? False when it cannot be asked. */
  ownPoolWins(out: bigint): Promise<boolean>;
  /** Read again now: does a swap this wallet sent, in any tab, still hold it? */
  holdsNow(): boolean;
  /** Write this swap's note: by its signature, or null for a wallet answer that was lost. */
  hold(note: { signature: string | null; lastValidBlockHeight: number | null; blockhash: NoteBlockhash | null; sentAt: number }): void;
  /** Is this note still there? A late read only completes a note that is, never brings back a released one. */
  stillHeld(note: { signature: string | null; sentAt: number }): boolean;
  release(signature: string): void;
  /** The wallet signs and nothing leaves the page; this page sends. Absent: the wallet cannot sign alone. */
  sign?(tx: VersionedTransaction): Promise<VersionedTransaction>;
  /** The wallet signs and sends: only for a wallet that cannot sign alone. */
  send(tx: VersionedTransaction): Promise<string>;
  rpc: WalletSwapDeps['rpc'];
  confirm?(signature: string): Promise<'confirmed' | 'reverted' | 'unknown'>;
}

export type JupiterLegEnd =
  /** Nothing reached the wallet, or it said no. `replan`: the figures changed, review again. */
  | { kind: 'not-sent'; title: string; message: string; replan?: true; unchecked?: true; refused?: { why: string | null } }
  | { kind: 'sent'; signature: string; outcome: 'confirmed' | 'reverted' | 'unknown'; quote: JupiterQuote; feeWaived: boolean }
  /** The wallet stopped without a signature after it may have sent: held by a note with none. */
  | { kind: 'lost'; message: string };

export interface JupiterLegArgs {
  /** The quote the review showed. */
  shown: JupiterQuote;
  inputMint: string;
  outputMint: string;
  /** Base units of the input: the swap share the review showed. */
  amount: string;
  slippageBps: number;
  user: string;
  priority: PriorityLevel;
  /** Presses in a row before this one whose test run could not run. */
  uncheckedBefore: number;
  /** "≈12 BAYLA with 0.1 SOL": completes "whether it sent ___". */
  words: string;
  /** The tickers the review showed, by mint: the count of a landed swap names the coins by them (lib/solana/landedCounts.ts). */
  names: Readonly<Record<string, string>>;
  /** Learned on the way: this pair's transaction goes out with no site fee (or with it again). */
  onNoFee?(noFee: boolean): void;
}

const thrownWords = (err: unknown): string => {
  const s = (err instanceof Error ? err.message : String(err ?? '')).replace(/\s+/g, ' ').trim();
  if (!s) return 'no reason was given';
  return s.length > 160 ? `${s.slice(0, 160)}…` : s;
};

const FEE_BACK_COPY = 'The site fee can be taken on this route now, so you receive slightly less. Nothing was sent. Review the new figures and press again.';
const FEE_GONE_COPY = 'The site fee cannot be taken on this route, so the figures changed. Nothing was sent. Review the new figures and press again.';
const movedCopy = (bps: number) => `The quote dropped beyond your ${(bps / 100).toFixed(2)}% slippage. Nothing was sent. Review the new figures and press again.`;

export async function sendJupiterLeg(d: JupiterLegDeps, a: JupiterLegArgs): Promise<JupiterLegEnd> {
  const routeChanged: JupiterLegEnd = { kind: 'not-sent', title: 'Route changed', message: OWN_ROUTE_COPY.ownNowWins, replan: true };
  let fresh: JupiterQuote;
  try {
    fresh = await d.getQuote({ inputMint: a.inputMint, outputMint: a.outputMint, amount: a.amount, slippageBps: a.slippageBps });
  } catch (e) {
    if (e instanceof NoRouteError) return { kind: 'not-sent', title: 'No route', message: 'Jupiter has no route for this swap just now. Nothing was sent.', replan: true };
    return { kind: 'not-sent', title: 'Not sent', message: nothingSentCopy('Jupiter’s price', thrownWords(e)) };
  }
  const carriesFee = d.swapCarriesPlatformFee(a.inputMint, a.outputMint);
  // The review showed a no-fee quote: a fee-bearing `fresh` sits under it by the fee alone,
  // so the like-for-like check is prepareJupiterSwap's (the swap page's rule).
  const shownWaived = carriesFee && !quoteHasPlatformFee(a.shown);
  // The reviewed figure is what was agreed to: a fresh one below its slippage floor is shown, never sent.
  if (!shownWaived) {
    try {
      const shownOut = BigInt(a.shown.outAmount);
      if (BigInt(fresh.outAmount) < shownOut - (shownOut * BigInt(a.slippageBps)) / 10_000n) return { kind: 'not-sent', title: 'Price moved', message: movedCopy(a.slippageBps), replan: true };
    } catch {
      /* unparseable: the test run below still guards */
    }
  }
  if (!carriesFee && (await d.ownPoolWins(BigInt(fresh.outAmount)))) return routeChanged;

  let prepared: Awaited<ReturnType<typeof prepareJupiterSwap>>;
  try {
    prepared = await prepareJupiterSwap(d, {
      fresh,
      shown: a.shown,
      inputMint: a.inputMint,
      outputMint: a.outputMint,
      amount: a.amount,
      slippageBps: a.slippageBps,
      user: a.user,
      priority: a.priority,
    });
  } catch (e) {
    return { kind: 'not-sent', title: 'Not sent', message: nothingSentCopy('Jupiter’s transaction for this swap', thrownWords(e)) };
  }
  if (prepared.status === 'blocked') {
    // A test run that could not run is no verdict (law 8); the second in a row is ours to say (D2).
    if (prepared.unchecked) {
      return a.uncheckedBefore + 1 < 2
        ? { kind: 'not-sent', title: 'Swap not checked', message: NOT_TEST_RUN_COPY, unchecked: true }
        : { kind: 'not-sent', title: 'Swap not checked', message: CHECK_KEEPS_FAILING, unchecked: true };
    }
    return { kind: 'not-sent', title: 'Swap would fail', message: refusedSaid(prepared, a.slippageBps), refused: { why: refusalWhy(prepared, a.slippageBps) } };
  }
  a.onNoFee?.(prepared.status === 'moved' || prepared.siteFeeWaived);
  if (prepared.status === 'moved') return { kind: 'not-sent', title: 'Price moved', message: movedCopy(a.slippageBps), replan: true };
  const sent = prepared.quote;
  if (carriesFee && (await d.ownPoolWins(BigInt(sent.outAmount)))) return routeChanged;
  // The review says what goes out, the site fee included. Reviewed with no site fee and the
  // fee can be taken now: that pays less than the review said. Reviewed with the fee and
  // this route's transaction goes out with none (the 6014 retry): the review said a fee that
  // is not taken. Either way it is reviewed again on the figures that would be sent.
  if (shownWaived !== prepared.siteFeeWaived) return { kind: 'not-sent', title: 'Quote changed', message: shownWaived ? FEE_BACK_COPY : FEE_GONE_COPY, replan: true };
  // A swap this wallet sent in another tab meanwhile holds this one. Nothing is awaited from here to the wallet.
  if (d.holdsNow()) return { kind: 'not-sent', title: 'Not sent', message: HELD_NOT_SENT };

  const tx = VersionedTransaction.deserialize(Uint8Array.from(atob(prepared.swapTransaction), (c) => c.charCodeAt(0)));
  // The swap page's send, step for step: the wallet signs, the page sends and watches, and
  // the note is written on the signature before the first byte leaves (walletSwapSend.ts).
  const end = await sendWalletSwap(
    {
      rpc: d.rpc,
      owner: new PublicKey(a.user),
      sign: d.sign,
      signAndSend: d.send,
      holdsNow: d.holdsNow,
      hold: d.hold,
      stillHeld: d.stillHeld,
      release: d.release,
      confirm: d.confirm,
    },
    tx,
    {
      words: a.words,
      slippageBps: a.slippageBps,
      timeoutMs: SWAP_CONFIRM_TIMEOUT_MS,
      count: {
        route: 'one-coin-add',
        pay: { mint: a.inputMint, symbol: a.names[a.inputMint] },
        buy: { mint: a.outputMint, symbol: a.names[a.outputMint] },
        paid: a.amount,
        got: sent.outAmount,
      },
    },
  );
  if (end.kind === 'not-sent') return { kind: 'not-sent', title: 'Not sent', message: end.message };
  if (end.kind === 'lost') return { kind: 'lost', message: end.message };
  return { kind: 'sent', signature: end.signature, outcome: end.outcome, quote: sent, feeWaived: prepared.siteFeeWaived };
}

/**
 * Step 1 sent and its note ended (the chain answered, or the hold was turned off or ran
 * out): did it land? From its status alone. 'unread' is no answer: never "did not land".
 */
export async function stepOneLanded(rpc: Pick<Connection, 'getSignatureStatuses'>, signature: string): Promise<'landed' | 'failed' | 'unread'> {
  try {
    const st = (await rpc.getSignatureStatuses([signature], { searchTransactionHistory: true }))?.value?.[0] ?? null;
    if (!st || (st.confirmationStatus !== 'confirmed' && st.confirmationStatus !== 'finalized')) return 'unread';
    return st.err ? 'failed' : 'landed';
  } catch {
    return 'unread';
  }
}

/**
 * What a confirmed transaction paid `owner` of `mint` (base units), from its own balance
 * records, or null when that cannot be read. SOL: the signer's lamports, its fee added back.
 */
export async function receivedBy(
  rpc: Partial<Pick<Connection, 'getTransaction'>>,
  signature: string,
  owner: string,
  mint: string,
  native: boolean,
): Promise<bigint | null> {
  if (!rpc.getTransaction) return null;
  try {
    const tx = await rpc.getTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
    const m = tx?.meta;
    if (!m || m.err) return null;
    let got: bigint;
    if (native) {
      const first = tx.transaction.message.staticAccountKeys[0]?.toBase58();
      const pre = m.preBalances[0];
      const post = m.postBalances[0];
      if (first !== owner || pre === undefined || post === undefined) return null;
      got = BigInt(post) - BigInt(pre) + BigInt(m.fee);
    } else {
      const sum = (list: typeof m.postTokenBalances) =>
        (list ?? []).filter((b) => b.owner === owner && b.mint === mint).reduce((s, b) => s + BigInt(b.uiTokenAmount.amount), 0n);
      got = sum(m.postTokenBalances) - sum(m.preTokenBalances);
    }
    return got > 0n ? got : null;
  } catch {
    return null;
  }
}

/**
 * How far a Jupiter quote moves the price, said as the swap page says it ("1.23%", "<0.01%"),
 * and in basis points for its warning. Null when the quote's field is missing or not a
 * number: never "0%".
 */
export function priceChangeOf(q: JupiterQuote): { text: string; bps: bigint | null } | null {
  const raw: unknown = q.priceImpactPct;
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  const pct = Math.abs(Number(raw) * 100);
  if (!Number.isFinite(pct)) return null;
  return { text: `${pct < 0.01 ? '<0.01' : pct.toFixed(2)}%`, bps: fractionToBps(pct / 100) };
}

/** "≈12.5 BAYLA with 0.1 SOL", the swap page's words for a trade. */
export const tradeWords = (out: string, outDecimals: number, outSymbol: string, inText: string) =>
  `≈${fromBaseUnits(out, outDecimals)} ${outSymbol} with ${inText}`;

/**
 * Step 1 landed and step 2 is owed: kept per wallet (localStorage, every tab) so a reload
 * or a trip away offers step 2 again and never step 1. A convenience only: storage can
 * be empty or throw, and the swap's own note is what stops a second send.
 */
export interface StepTwoNote {
  pool: string;
  paid: 'quote' | 'token';
  kept: bigint;
  got: bigint;
  /** False: `got` is the least the swap could pay, as what it paid could not be read. */
  gotExact: boolean;
  /** The slippage picked for step 1, which step 2 opens with. */
  bps: bigint;
  signature: string;
  at: number;
  /**
   * What was chosen for both steps, in the paid coin's base units (island answer thirty-five):
   * step 2 says it back, so what step 1 left is never read as a wrong amount. Absent on a note
   * written before that answer.
   */
  total?: bigint;
  /**
   * The deposit sent for this step 2 that had no answer when it was sent (the train's second review, #1422): a
   * step 2 opened again (the sheet closed, a reload, another wallet and back) asks for its answer before it
   * offers the deposit again. Absent while none is out.
   */
  deposit?: string;
}
export const STEP_TWO_TTL_MS = 60 * 60_000;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
const stepTwoKey = (wallet: string) => `lp:one-coin:${wallet}`;
const UNITS = /^\d{1,30}$/;

export function readStepTwo(wallet: string, pool: string, now: number = Date.now()): StepTwoNote | null {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(stepTwoKey(wallet)) ?? 'null');
    if (!Array.isArray(raw)) return null;
    for (const x of raw as Record<string, unknown>[]) {
      if (!x || x.pool !== pool || (x.paid !== 'quote' && x.paid !== 'token')) continue;
      if (typeof x.kept !== 'string' || !UNITS.test(x.kept) || typeof x.got !== 'string' || !UNITS.test(x.got)) continue;
      if (typeof x.at !== 'number' || now - x.at > STEP_TWO_TTL_MS || typeof x.signature !== 'string') continue;
      const bps = typeof x.bps === 'string' && /^\d{1,4}$/.test(x.bps) && BigInt(x.bps) <= 10_000n ? BigInt(x.bps) : DEFAULT_SLIPPAGE_BPS;
      // A total is kept only when it is more than what was kept back: anything else is no total.
      const total = typeof x.total === 'string' && UNITS.test(x.total) && BigInt(x.total) > BigInt(x.kept) ? BigInt(x.total) : null;
      const deposit = typeof x.deposit === 'string' && SIGNATURE.test(x.deposit) ? x.deposit : null;
      return {
        pool, paid: x.paid, kept: BigInt(x.kept), got: BigInt(x.got), gotExact: x.gotExact === true, bps, signature: x.signature, at: x.at,
        ...(total !== null ? { total } : {}),
        ...(deposit !== null ? { deposit } : {}),
      };
    }
  } catch {
    /* storage unreadable: nothing remembered */
  }
  return null;
}

function writeStepTwo(wallet: string, pool: string, n: StepTwoNote | null): void {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(stepTwoKey(wallet)) ?? '[]');
    const rest = (Array.isArray(raw) ? (raw as { pool?: unknown }[]) : []).filter((x) => x && x.pool !== pool).slice(0, 15);
    const all = n ? [{ ...n, kept: n.kept.toString(), got: n.got.toString(), bps: n.bps.toString(), total: n.total?.toString() }, ...rest] : rest;
    if (all.length) localStorage.setItem(stepTwoKey(wallet), JSON.stringify(all));
    else localStorage.removeItem(stepTwoKey(wallet));
  } catch {
    /* storage unavailable: this tab still shows step 2 */
  }
}
export const saveStepTwo = (wallet: string, n: StepTwoNote) => writeStepTwo(wallet, n.pool, n);
export const clearStepTwo = (wallet: string, pool: string) => writeStepTwo(wallet, pool, null);

/** The deposit `deposit` went out for step 2 `step` with no answer yet: saved with it, while that step is the one saved. */
export function keepStepTwoDeposit(wallet: string, pool: string, step: string, deposit: string): void {
  const saved = readStepTwo(wallet, pool);
  if (saved?.signature === step) saveStepTwo(wallet, { ...saved, deposit });
}

/** That deposit was refused, expired or let go: step 2 is owed again with no deposit to wait on. */
export function forgetStepTwoDeposit(wallet: string, pool: string, step: string, deposit: string): void {
  const saved = readStepTwo(wallet, pool);
  if (saved?.signature !== step || saved.deposit !== deposit) return;
  const { deposit: _gone, ...rest } = saved;
  void _gone;
  saveStepTwo(wallet, rest);
}

/** That deposit landed: its step 2 is done, so its note goes, while it is still the one saved. */
export function endStepTwo(wallet: string, pool: string, step: string): void {
  if (readStepTwo(wallet, pool)?.signature === step) clearStepTwo(wallet, pool);
}
