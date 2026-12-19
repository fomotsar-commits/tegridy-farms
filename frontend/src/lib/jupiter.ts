// Jupiter Swap API client for the Solana fee-capture surface (Surface A).
//
// All calls go to our same-origin hardened proxy (/api/jupiter/*), which
// forwards to lite-api.jup.ag server-side. Supports ANY pair. The platform fee
// is attached ONLY when a leg of the pair is in our pre-created fee-ATA set
// {wSOL, USDC, USDT}: Jupiter requires the fee account to already exist, and for
// ExactIn the fee mint may be the input OR output side — so that one set covers
// both directions of any pair touching SOL, USDC or USDT. For any other pair the
// swap runs fee-free, so an arbitrary pair can never break. No own program.
import { listedUsdPrices } from './solana/lp/sharedPrices';
import { PublicKey, TransactionInstruction, VersionedTransaction } from '@solana/web3.js';
import { ASSOCIATED_TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token';
import {
  JUPITER_PROXY_BASE,
  JUPITER_TOKENS_BASE,
  SOLANA_RPC_PROXY_PATH,
  SOLANA_FEE_ACCOUNT,
  SOLANA_MAJOR_PAIR_FEE_BPS,
  SOLANA_PLATFORM_FEE_BPS,
  SOL_MINT,
  USDC_MINT,
  USDT_MINT,
} from './solana';
import { LST_TOKENS, SOL, USDC, USDT } from './solanaTokenList';
import { JupiterBusyError, jupiterBusy } from './solana/swap/jupiterBusy';
import { JUPITER_SWAP_PROGRAM, JupiterTxRefused, jupiterSwapIxRefusal, jupiterTxRefusal, type JupiterTxExpectation } from './solana/swap/jupiterTxGuard';
import { withWalletGuardRoom } from './solana/swap/walletGuardRoom';
import { fitsOneTx, withCallTransfer } from './solana/swap/callTransfer';
import type { CallCutWhy } from './call/callMoney';

/** Every transaction Jupiter returns is read against the trade on screen before any caller can sign it. */
function checked(b64: string, expect: JupiterTxExpectation): string {
  const why = jupiterTxRefusal(b64, expect);
  if (why) throw new JupiterTxRefused(why);
  return b64;
}

// We only read a few fields; the whole object is passed back to /swap verbatim,
// so keep an index signature for the rest of Jupiter's response shape.
export interface JupiterQuote {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  swapMode: string;
  slippageBps: number;
  priceImpactPct: string;
  routePlan: unknown[];
  /** Jupiter's own record of the platform fee this quote was priced with. Null or absent on a no-fee quote. */
  platformFee?: { amount?: string; feeBps?: number } | null;
  [key: string]: unknown;
}

/**
 * Pick the fee mint for a pair, or null for no fee. We can only collect a fee in
 * a mint whose ATA the fee wallet has pre-created (create-fee-atas.mjs): the set is
 * {wSOL, USDC, USDT}, all legacy SPL. For ExactIn the fee mint may be either leg;
 * ExactOut allows the input mint only. Stable coins first (USDC, then USDT: no wSOL
 * dust), SOL last. Pure, so it's unit-testable; the enabled gating is at the call sites.
 */
export function pickFeeMint(
  inputMint: string,
  outputMint: string,
  swapMode: string = 'ExactIn',
): string | null {
  const candidates = swapMode === 'ExactOut' ? [inputMint] : [inputMint, outputMint];
  if (candidates.includes(USDC_MINT)) return USDC_MINT;
  if (candidates.includes(USDT_MINT)) return USDT_MINT;
  if (candidates.includes(SOL_MINT)) return SOL_MINT;
  return null;
}

/** The majors: SOL, the two big stablecoins and the staked-SOL tokens the site lists. */
export const MAJOR_MINTS: ReadonlySet<string> = new Set([SOL.mint, USDC.mint, USDT.mint, ...LST_TOKENS.map((t) => t.mint)]);

/** The site's fee on a pair: the lower major rate when both sides are majors, else the standard rate. */
export function platformFeeBpsFor(inputMint: string, outputMint: string): number {
  return inputMint !== outputMint && MAJOR_MINTS.has(inputMint) && MAJOR_MINTS.has(outputMint)
    ? SOLANA_MAJOR_PAIR_FEE_BPS
    : SOLANA_PLATFORM_FEE_BPS;
}

/** A platform fee can be collected only when a fee account is configured + bps > 0. */
function feeEnabled(): boolean {
  return SOLANA_FEE_ACCOUNT.length > 0 && SOLANA_PLATFORM_FEE_BPS > 0;
}

/**
 * Derive the fee token account (ATA of `feeMint` owned by the fee wallet).
 * `feeMint` is always legacy SPL {wSOL, USDC, USDT}, so the default token program
 * is correct. `allowOwnerOffCurve = true` because the owner may be a Squads PDA.
 */
function feeAccountFor(feeMint: string): string | null {
  if (!SOLANA_FEE_ACCOUNT) return null;
  try {
    const owner = new PublicKey(SOLANA_FEE_ACCOUNT);
    return getAssociatedTokenAddressSync(new PublicKey(feeMint), owner, true).toBase58();
  } catch {
    return null;
  }
}

/**
 * Would a swap of this pair be built WITH the platform fee? The one decision
 * getQuote and buildSwapTransaction both follow, exported so the send path can
 * tell "a fee-bearing build failed" from "there was never a fee to drop".
 */
export function swapCarriesPlatformFee(inputMint: string, outputMint: string, swapMode: string = 'ExactIn'): boolean {
  return feeEnabled() && pickFeeMint(inputMint, outputMint, swapMode) !== null;
}

/** Does this quote say, in Jupiter's own field, that a platform fee is priced in? */
export function quoteHasPlatformFee(quote: JupiterQuote): boolean {
  const pf = quote.platformFee;
  if (pf === null || pf === undefined) return false;
  if (typeof pf !== 'object') return true;
  const zeroBps = pf.feeBps === undefined || pf.feeBps === 0;
  const zeroAmount = pf.amount === undefined || pf.amount === '0';
  return !(zeroBps && zeroAmount);
}

/**
 * Jupiter's own answer that it has no route for this pair and amount.
 *
 * Our proxy turns Jupiter's "no route" codes into a 404 with the fixed body
 * {"error":"No route","code":"NO_ROUTE"} (api/aggregator.js noRouteErrorCodes)
 * and every other upstream failure into a 502. Only that exact answer is "no
 * route". A 429, a 502, a dropped request or a 404 without the code is a quote
 * that could not be FETCHED, and a caller must never word that as "no route":
 * it tells a trader the token cannot be bought when the truth is that we did
 * not get an answer. Same rule as lib/solana/lp/outsidePrice.ts.
 */
export class NoRouteError extends Error {
  constructor() {
    super('No route for this pair / amount.');
    this.name = 'NoRouteError';
  }
}

/** The proxy's "no route" answer, and nothing else (api/_lib/aggregator-proxy.js). */
async function isNoRouteAnswer(res: Response): Promise<boolean> {
  if (res.status !== 404) return false;
  try {
    const body = (await res.json()) as { code?: unknown } | null;
    return body !== null && typeof body === 'object' && body.code === 'NO_ROUTE';
  } catch {
    return false;
  }
}

export async function getQuote(params: {
  inputMint: string;
  outputMint: string;
  /** Integer amount in the INPUT mint's base units. */
  amount: string;
  slippageBps: number;
  signal?: AbortSignal;
  /**
   * Ask for the quote with NO platform fee even on a fee-supported pair. Set only
   * after a fee-bearing build of the pair failed simulation with Jupiter's 6014:
   * by the fee retry (lib/solana/swap/jupiterFeeRetry.ts), and by the swap page's
   * later quotes of that pair.
   */
  noPlatformFee?: boolean;
  /**
   * One pool's DEX, direct: the island order asks for a single hop on the DEX of the pool
   * it names (lib/solana/swap/islandBasketSol.ts checks the pool Jupiter answers with).
   */
  pin?: { dex: string };
  /** A buy through a call (lib/call/callMoney.ts): the venue's fee is asked less the caller's cut, which the build pays beside it. */
  call?: { cutBps: number };
  /**
   * The most accounts the route may name (Jupiter's own cap). Set for a split's quotes
   * (SPLIT_MAX_ACCOUNTS): the aggregator's instruction then fits beside our pool's in one
   * transaction with no lookup table. Asked lower when a called buy's cut did not fit.
   */
  maxAccounts?: number;
  /**
   * One of a split's quotes (its part's, and at a press the whole order's): marked `split=1`
   * so the proxy spends it from the split's own share of the site's Jupiter allowance
   * (api/aggregator.js pathLimit), not from what the ordinary quotes and swaps share.
   */
  split?: boolean;
}): Promise<JupiterQuote> {
  const qs = new URLSearchParams({
    inputMint: params.inputMint,
    outputMint: params.outputMint,
    amount: params.amount,
    slippageBps: String(params.slippageBps),
    swapMode: 'ExactIn',
    restrictIntermediateTokens: 'true',
    // Jupiter's V1 instructions refuse the venue's SOL fee when the coin bought is Token-2022
    // (6014, every time, so the no-fee rebuild went out instead). V2 takes it; the swap built
    // from this quote follows the quote's version.
    instructionVersion: 'V2',
  });
  if (params.maxAccounts !== undefined) qs.set('maxAccounts', String(params.maxAccounts));
  if (params.split) qs.set('split', '1');
  if (params.pin) {
    qs.set('onlyDirectRoutes', 'true');
    qs.set('dexes', params.pin.dex);
  }
  // Attach the platform fee ONLY when a leg of the pair is fee-supported. The
  // SAME decision drives /swap, so platformFeeBps is never sent without a
  // matching feeAccount (which Jupiter rejects) and the fee account always exists.
  const feeBps = !params.noPlatformFee && feeEnabled() && pickFeeMint(params.inputMint, params.outputMint) ? platformFeeBpsFor(params.inputMint, params.outputMint) : 0;
  if (params.call && (feeBps !== SOLANA_PLATFORM_FEE_BPS || params.call.cutBps <= 0 || params.call.cutBps >= feeBps)) {
    throw new Error('A call’s cut was asked on a swap that carries no venue fee to cut it from.');
  }
  if (feeBps > 0) qs.set('platformFeeBps', String(feeBps - (params.call?.cutBps ?? 0)));
  const res = await fetch(`${JUPITER_PROXY_BASE}/quote?${qs.toString()}`, {
    headers: { Accept: 'application/json' },
    signal: params.signal,
  });
  if (await isNoRouteAnswer(res)) throw new NoRouteError();
  if (!res.ok) {
    const said = `Quote unavailable (${res.status})`;
    throw jupiterBusy(res.status) ? new JupiterBusyError(said, res.status) : new Error(said);
  }
  return (await res.json()) as JupiterQuote;
}

/**
 * Priority-fee levels for the swap build ("Speed" in the UI). Each maps to
 * Jupiter's priorityLevelWithMaxLamports, hard-capped at MAX_PRIORITY_LAMPORTS
 * so a congestion spike can never charge more than the disclosed ceiling.
 */
export type PriorityLevel = 'medium' | 'high' | 'veryHigh';
export const MAX_PRIORITY_LAMPORTS = 5_000_000; // 0.005 SOL — disclosed in the UI

/**
 * A called buy's cut was left out of the swap, so nothing was built with it: the route did not fit one
 * transaction with it ('too-long'), or the transfer could not be added exactly ('not-added'). The send
 * asks again for fewer accounts, then goes without the cut and says so (lib/call/calledBuy.ts).
 */
export class CallCutLeftOut extends Error {
  readonly why: Extract<CallCutWhy, 'too-long' | 'not-added'>;
  constructor(why: Extract<CallCutWhy, 'too-long' | 'not-added'>) {
    super(why === 'too-long' ? 'With the caller’s cut this route does not fit one transaction.' : 'The caller’s cut could not be added to this swap.');
    this.name = 'CallCutLeftOut';
    this.why = why;
  }
}

/** The cut a called buy's swap carries: `lamports` to `caller`, with the call's key; the quote was asked `cutBps` under the venue fee. */
export interface SwapCall {
  caller: string;
  reference: string;
  cutBps: number;
  lamports: bigint;
}

/**
 * The venue's fee account for a build of this quote. Derived from the SAME pair-aware
 * decision as the quote, so platformFeeBps + feeAccount stay coupled (both present, or
 * neither). Null for a no-fee build, or a pair the fee cannot be taken on.
 */
function buildFeeAccount(quote: JupiterQuote, noPlatformFee: boolean | undefined): string | null {
  const feeMint = !noPlatformFee && feeEnabled() ? pickFeeMint(quote.inputMint, quote.outputMint, quote.swapMode) : null;
  return feeMint ? feeAccountFor(feeMint) : null;
}

/**
 * Build the (unsigned) swap transaction from a quote. Returns the base64
 * `swapTransaction` (a serialized VersionedTransaction) for the wallet to sign.
 */
export async function buildSwapTransaction(params: {
  quote: JupiterQuote;
  userPublicKey: string;
  /** Omitted → Jupiter's default fee behavior (how v1 always ran). */
  priorityLevel?: PriorityLevel;
  /** Build with NO fee account. Must be paired with a quote taken with noPlatformFee. */
  noPlatformFee?: boolean;
  /** A buy through a call: its cut is added after Jupiter's swap, in the same transaction (callTransfer.ts). */
  call?: SwapCall;
}): Promise<string> {
  // A no-fee build of a quote that was priced WITH a fee would hand Jupiter
  // platformFeeBps and no feeAccount, which it rejects. Refuse it here so the
  // two halves cannot drift apart.
  if (params.noPlatformFee && quoteHasPlatformFee(params.quote)) {
    throw new Error('Could not build swap (the no-fee build was given a fee-bearing quote)');
  }
  // The cut comes out of the venue's fee: a build that carries none has nothing to cut it from.
  if (params.call && (params.noPlatformFee || !swapCarriesPlatformFee(params.quote.inputMint, params.quote.outputMint, params.quote.swapMode))) {
    throw new Error('Could not build swap (a call’s cut on a swap that carries no venue fee)');
  }
  const feeAccount = buildFeeAccount(params.quote, params.noPlatformFee);
  const body: Record<string, unknown> = {
    quoteResponse: params.quote,
    userPublicKey: params.userPublicKey,
    wrapAndUnwrapSol: true,
    dynamicComputeUnitLimit: true,
  };
  if (params.priorityLevel) {
    body.prioritizationFeeLamports = {
      priorityLevelWithMaxLamports: {
        maxLamports: MAX_PRIORITY_LAMPORTS,
        priorityLevel: params.priorityLevel,
      },
    };
  }
  if (feeAccount) body.feeAccount = feeAccount;
  const res = await fetch(`${JUPITER_PROXY_BASE}/swap`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const said = `Could not build swap (${res.status})`;
    throw jupiterBusy(res.status) ? new JupiterBusyError(said, res.status) : new Error(said);
  }
  const json = (await res.json()) as { swapTransaction?: string };
  if (!json.swapTransaction) throw new Error('No swap transaction returned');
  const call = params.call;
  let tx = json.swapTransaction;
  if (call) {
    const withCut = withCallTransfer(tx, { payer: params.userPublicKey, caller: call.caller, reference: call.reference, lamports: call.lamports });
    if (!withCut) throw new CallCutLeftOut('not-added');
    if (!fitsOneTx(withCut)) throw new CallCutLeftOut('too-long');
    tx = withCut;
  }
  // Room for the wallet's own safety check, then read like any answer from Jupiter.
  return checked(withWalletGuardRoom(tx, MAX_PRIORITY_LAMPORTS), {
    kind: 'swap',
    user: params.userPublicKey,
    quote: params.quote,
    // The rate the quote asked for (getQuote's platformFeeBpsFor), never the base rate: a
    // pair of majors is quoted at 5 bp, and holding its swap to 50 refused every SOL ↔
    // USDC, USDT or staked-SOL swap as "a different fee than the venue set".
    feeBps: feeAccount ? platformFeeBpsFor(params.quote.inputMint, params.quote.outputMint) : 0,
    feeAccount,
    maxPriorityLamports: MAX_PRIORITY_LAMPORTS,
    ...(call ? { call: { caller: call.caller, reference: call.reference, cutBps: call.cutBps, lamports: call.lamports.toString() } } : {}),
  });
}

/**
 * Accounts a split's aggregator route may name, at most (getQuote `maxAccounts`). With our
 * pool's swap and the SOL wrap beside it, a version 1 transaction then stays under its 4,096
 * bytes with every account written out, as the site's builder writes them.
 */
export const SPLIT_MAX_ACCOUNTS = 40;

interface WireIx {
  programId: string;
  accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  data: string;
}

/** The aggregator's part of a split: its one swap instruction, and the venue fee it was built with. */
export interface AggregatorSwapLeg {
  ix: TransactionInstruction;
  feeBps: number;
  feeAccount: string | null;
}

const wireBytes = (b64: string): Uint8Array => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/**
 * A setup step the split's own transaction already takes: the signer opening their own
 * account for one of the trade's two coins (create-if-missing, or create). Anything else
 * Jupiter asks to run first is a step the split does not take.
 */
function opensOwnAccount(w: WireIx, user: string, quote: JupiterQuote): boolean {
  if (w.programId !== ASSOCIATED_TOKEN_PROGRAM_ID.toBase58()) return false;
  const d = wireBytes(w.data);
  if (!(d.length === 0 || (d.length === 1 && (d[0] === 0 || d[0] === 1)))) return false;
  const [payer, , owner, mint] = w.accounts.map((a) => a.pubkey);
  return payer === user && owner === user && (mint === quote.inputMint || mint === quote.outputMint);
}

/**
 * Jupiter's swap instruction ALONE for a quote, for a split: it goes into a transaction the
 * site builds itself, after our pool's swap (launcher/solana/write/venueSwap.ts
 * prepareSplitSwap). The site wraps and unwraps SOL itself (`wrapAndUnwrapSol: false`), sets
 * the budget itself and opens the signer's accounts itself, so a setup step is accepted only
 * when it opens one of those (and is then dropped), and any cleanup, token-ledger or other
 * step means no split. The swap instruction is read against the quote before it is returned,
 * and again, byte by byte, inside the built transaction (intent.ts).
 */
export async function buildSwapInstructions(params: {
  quote: JupiterQuote;
  userPublicKey: string;
  /** Build with NO fee account. Must be paired with a quote taken with noPlatformFee. */
  noPlatformFee?: boolean;
  signal?: AbortSignal;
}): Promise<AggregatorSwapLeg> {
  if (params.noPlatformFee && quoteHasPlatformFee(params.quote)) {
    throw new Error('Could not build swap (the no-fee build was given a fee-bearing quote)');
  }
  const user = params.userPublicKey;
  const feeAccount = buildFeeAccount(params.quote, params.noPlatformFee);
  const body: Record<string, unknown> = {
    quoteResponse: params.quote,
    userPublicKey: user,
    wrapAndUnwrapSol: false,
    dynamicComputeUnitLimit: false,
  };
  if (feeAccount) body.feeAccount = feeAccount;
  const res = await fetch(`${JUPITER_PROXY_BASE}/swap-instructions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    signal: params.signal,
  });
  if (!res.ok) {
    const said = `Could not build swap (${res.status})`;
    throw jupiterBusy(res.status) ? new JupiterBusyError(said, res.status) : new Error(said);
  }
  const json = (await res.json()) as {
    swapInstruction?: WireIx;
    setupInstructions?: WireIx[];
    cleanupInstruction?: WireIx | null;
    otherInstructions?: WireIx[];
    tokenLedgerInstruction?: WireIx | null;
  };
  const w = json.swapInstruction;
  if (!w) throw new Error('No swap instruction returned');
  if (json.cleanupInstruction || json.tokenLedgerInstruction || (json.otherInstructions?.length ?? 0) > 0) {
    throw new JupiterTxRefused('it needs steps around the swap that a split does not take');
  }
  if ((json.setupInstructions ?? []).some((s) => !opensOwnAccount(s, user, params.quote))) {
    throw new JupiterTxRefused('it needs a setup step that a split does not take');
  }
  if (w.programId !== JUPITER_SWAP_PROGRAM) throw new JupiterTxRefused('it calls a program this trade does not use');
  if (w.accounts.some((a) => a.isSigner && a.pubkey !== user)) throw new JupiterTxRefused('it needs another signer than your wallet');
  // The rate the quote asked for (getQuote's platformFeeBpsFor), as buildSwapTransaction holds it.
  const feeBps = feeAccount ? platformFeeBpsFor(params.quote.inputMint, params.quote.outputMint) : 0;
  const data = wireBytes(w.data);
  const why = jupiterSwapIxRefusal(w.accounts.map((a) => a.pubkey), data, { kind: 'swap', user, quote: params.quote, feeBps, feeAccount });
  if (why) throw new JupiterTxRefused(why);
  const ix = new TransactionInstruction({
    programId: new PublicKey(w.programId),
    keys: w.accounts.map((a) => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })),
    data: Buffer.from(data),
  });
  return { ix, feeBps, feeAccount };
}

/** Convert a human decimal string to an integer base-unit string (no floats). */
export function toBaseUnits(amount: string, decimals: number): string | null {
  const m = amount.trim().match(/^(\d*)(?:\.(\d*))?$/);
  if (!m) return null;
  const whole = m[1] ?? '';
  const frac = (m[2] ?? '').slice(0, decimals).padEnd(decimals, '0');
  const combined = `${whole}${frac}`.replace(/^0+/, '');
  return combined === '' ? null : combined;
}

/**
 * Limit-order receive amount in the BUY token's base units, at full typed
 * precision. The naive shape — toBaseUnits(price, buyDecimals) first, multiply
 * after — silently truncates every typed price digit beyond the buy token's
 * decimals, flooring the order rate scaled by order size, and makes any
 * fractional price on a 0-decimal buy token unrepresentable (null). Parse the
 * price digits at their own scale instead and apply ONE floor at the end:
 *   taking = making × priceDigits × 10^buyDec ÷ (10^payDec × 10^priceScale)
 */
export function limitTakingAmount(
  makingAmount: string | null,
  price: string,
  payDecimals: number,
  buyDecimals: number,
): string | null {
  if (!makingAmount) return null;
  const m = price.trim().match(/^(\d*)(?:\.(\d*))?$/);
  if (!m) return null;
  const digits = `${m[1] ?? ''}${m[2] ?? ''}`;
  if (!/[1-9]/.test(digits)) return null;
  const priceScale = (m[2] ?? '').length;
  const taking =
    (BigInt(makingAmount) * BigInt(digits) * 10n ** BigInt(buyDecimals)) /
    (10n ** BigInt(payDecimals) * 10n ** BigInt(priceScale));
  return taking === 0n ? null : taking.toString();
}

/** Convert an integer base-unit string back to a human decimal string. */
export function fromBaseUnits(raw: string, decimals: number): string {
  if (decimals === 0) return raw;
  const s = raw.padStart(decimals + 1, '0');
  const whole = s.slice(0, s.length - decimals);
  // Trailing zeros stripped by index, NOT by /0+$/. That regex backtracks
  // quadratically on a long run of zeros (CodeQL js/polynomial-redos), and the
  // run length here is not ours to bound: `decimals` comes off the token, so a
  // hostile mint declaring a large value makes this string as long as it likes.
  // Walking back from the end is linear and cannot backtrack at all.
  const fracRaw = s.slice(s.length - decimals);
  let end = fracRaw.length;
  while (end > 0 && fracRaw[end - 1] === '0') end -= 1;
  const frac = fracRaw.slice(0, end);
  return frac ? `${whole}.${frac}` : whole;
}

// ─── Conversion polish: USD prices + route transparency ─────────────────────

/**
 * USD prices for a set of mints in one price/v3 call (via our proxy). `shared`: the read
 * the proxy keeps at the edge for 30 s (`priceCheck`, api/aggregator.js), so every visitor
 * asking for the same list shares one Jupiter call; never where the price sizes a trade.
 */
export async function getUsdPrices(mints: string[], signal?: AbortSignal, opts: { shared?: boolean } = {}): Promise<Record<string, number>> {
  let ids = [...new Set(mints.filter(Boolean))];
  if (ids.length === 0) return {};
  // A shared read takes the venue's list first (one price/v3 call for everyone, api/outside-prices.js;
  // island answer twenty-four): price/v3 is asked only about mints the loop never asked about.
  let listed: Record<string, number> = {};
  if (opts.shared) {
    const l = await listedUsdPrices(ids);
    if (l) {
      listed = l.prices;
      ids = l.unknown;
      if (ids.length === 0) return listed;
    }
  }
  const res = await fetch(`${JUPITER_TOKENS_BASE}/price/v3?ids=${ids.join(',')}${opts.shared ? '&priceCheck=1' : ''}`, {
    headers: { Accept: 'application/json' },
    signal,
  });
  if (!res.ok) throw new Error(`Price fetch failed (${res.status})`);
  const json = (await res.json()) as Record<string, { usdPrice?: number } | null>;
  const out: Record<string, number> = { ...listed };
  for (const [mint, v] of Object.entries(json)) {
    if (v && typeof v.usdPrice === 'number') out[mint] = v.usdPrice;
  }
  return out;
}

/** Distinct DEX names a quote routes through, e.g. ["Raydium","Orca"]. */
export function routeLabels(quote: JupiterQuote): string[] {
  const plan = quote.routePlan;
  if (!Array.isArray(plan)) return [];
  const labels = plan
    .map((s) => (s as { swapInfo?: { label?: string } })?.swapInfo?.label)
    .filter((l): l is string => typeof l === 'string' && l.length > 0);
  return [...new Set(labels)];
}

// ─── Trust & safety: Shield warnings + pre-sign simulation ──────────────────

export interface ShieldWarning {
  type?: string;
  message: string;
  /** 'info' | 'warning' — the two tiers Jupiter Shield emits. Render by severity. */
  severity: string;
}

/**
 * Jupiter Shield — curated per-mint risk warnings (honeypot / freeze authority /
 * transfer fee / low liquidity …). Keyless via our proxy. Call once per pair on
 * token-select; render by SEVERITY, never switch on `type` (Jupiter adds codes).
 * Returns a map of mint → warnings.
 */
export async function getShield(mints: string[], signal?: AbortSignal): Promise<Record<string, ShieldWarning[]>> {
  const ids = [...new Set(mints.filter(Boolean))];
  if (ids.length === 0) return {};
  const res = await fetch(`${JUPITER_TOKENS_BASE}/ultra/v1/shield?mints=${ids.join(',')}`, {
    headers: { Accept: 'application/json' },
    signal,
  });
  if (!res.ok) throw new Error(`Shield failed (${res.status})`);
  const json = (await res.json()) as { warnings?: Record<string, ShieldWarning[]> };
  const warnings = json.warnings;
  if (!warnings || typeof warnings !== 'object') return {};
  const out: Record<string, ShieldWarning[]> = {};
  for (const [mint, list] of Object.entries(warnings)) {
    if (Array.isArray(list)) {
      out[mint] = list.filter((w): w is ShieldWarning => !!w && typeof w.message === 'string' && typeof w.severity === 'string');
    }
  }
  return out;
}

function parseSimError(err: unknown, logs?: string[]): string {
  const failLog = (logs ?? []).find((l) => /failed|insufficient|slippage|custom program error|0x/i.test(l));
  if (failLog) return failLog.replace(/^Program (log|failed): /, '').slice(0, 140);
  const errStr = typeof err === 'string' ? err : JSON.stringify(err);
  return errStr.slice(0, 140);
}

/** Jupiter's aggregator program (v6), the only program whose 6014 the fee retry listens to. */
export const JUPITER_PROGRAM_ID = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
/** Jupiter v6 custom error 6014 (0x177e), IncorrectTokenProgramID. */
export const JUPITER_INCORRECT_TOKEN_PROGRAM_ID = 6014;
/** Jupiter v6 custom error 6001 (0x1771), SlippageToleranceExceeded: the route ran and paid under the minimum. */
export const JUPITER_SLIPPAGE_EXCEEDED = 6001;
// The runtime's own failure line. A program cannot forge it: anything a program
// prints arrives as "Program log: ...", which this anchored pattern never matches.
const PROGRAM_FAILED_LINE = /^Program [1-9A-HJ-NP-Za-km-z]{32,44} failed: /;

/**
 * Did this simulation fail with EXACTLY Jupiter's 6014, raised BY the Jupiter
 * program? That is how a platform fee on the input side fails on a route whose
 * pool cannot take it (SOL -> BAYLA over Pump.fun AMM, 2026-10). It is the one
 * failure the send path may answer by rebuilding without the fee.
 *
 * All three must hold, and none of them can be set by a page URL, a token name
 * or a route label:
 *   1. the RPC's structured error is InstructionError[i, { Custom: 6014 }];
 *   2. instruction i of the transaction WE built is a call into Jupiter;
 *   3. the first program the runtime reports as failed is Jupiter, with that
 *      code. A pool or token program that fails first with its own 6014 (and
 *      lets Jupiter pass it up) is therefore NOT this error.
 * Anything unreadable is "no".
 */
export function isJupiterIncorrectTokenProgram(b64Tx: string, err: unknown, logs: unknown): boolean {
  return jupiterRaised(b64Tx, err, logs, JUPITER_INCORRECT_TOKEN_PROGRAM_ID);
}

/** The three checks above, for any one of Jupiter's own custom codes. */
function jupiterRaised(b64Tx: string, err: unknown, logs: unknown, code: number): boolean {
  if (!err || typeof err !== 'object') return false;
  const ie = (err as { InstructionError?: unknown }).InstructionError;
  if (!Array.isArray(ie) || ie.length !== 2) return false;
  const index: unknown = ie[0];
  const detail: unknown = ie[1];
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) return false;
  if (!detail || typeof detail !== 'object') return false;
  const keys = Object.keys(detail);
  if (keys.length !== 1 || keys[0] !== 'Custom') return false;
  if ((detail as { Custom?: unknown }).Custom !== code) return false;
  try {
    const message = VersionedTransaction.deserialize(Uint8Array.from(atob(b64Tx), (c) => c.charCodeAt(0))).message;
    const ix = message.compiledInstructions[index];
    const program = ix ? message.staticAccountKeys[ix.programIdIndex] : undefined;
    if (!program || program.toBase58() !== JUPITER_PROGRAM_ID) return false;
  } catch {
    return false;
  }
  if (!Array.isArray(logs)) return false;
  const firstFailed: unknown = logs.find((l) => typeof l === 'string' && PROGRAM_FAILED_LINE.test(l));
  return firstFailed === `Program ${JUPITER_PROGRAM_ID} failed: custom program error: 0x${code.toString(16)}`;
}

/**
 * Why a test run refused, for the trader, read ONLY from what the runtime wrote: its own
 * failure line, the System Program's line for a transfer that was short, or a one-word
 * network error. A line a program printed ("Program log: ...") is never read: a token's
 * own code could word it. `said` names a program by the ends of its address.
 */
export type SwapRefusalCause =
  | { kind: 'price-limit' }
  | { kind: 'low-sol'; had: bigint; needed: bigint }
  | { kind: 'runtime'; said: string };

const SHORT_TRANSFER_LINE = /^Transfer: insufficient lamports (\d+), need (\d+)$/;
const FAILED_LINE_PARTS = /^Program ([1-9A-HJ-NP-Za-km-z]{32,44}) failed: (.{1,80})$/;

export function refusalCause(b64Tx: string, err: unknown, logs: unknown): SwapRefusalCause | null {
  if (jupiterRaised(b64Tx, err, logs, JUPITER_SLIPPAGE_EXCEEDED)) return { kind: 'price-limit' };
  const lines = Array.isArray(logs) ? logs.filter((l): l is string => typeof l === 'string') : [];
  for (const l of lines) {
    const short = SHORT_TRANSFER_LINE.exec(l);
    if (short) return { kind: 'low-sol', had: BigInt(short[1]!), needed: BigInt(short[2]!) };
  }
  for (const l of lines) {
    const failed = FAILED_LINE_PARTS.exec(l);
    if (failed) return { kind: 'runtime', said: `${failed[2]} in program ${failed[1]!.slice(0, 4)}…${failed[1]!.slice(-4)}` };
  }
  return typeof err === 'string' && /^[A-Za-z]{1,40}$/.test(err) ? { kind: 'runtime', said: err } : null;
}

export interface SwapSimulation {
  ok: boolean;
  reason: string | null;
  /** True only for Jupiter's own 6014: see isJupiterIncorrectTokenProgram. Never true when ok. */
  jupiterIncorrectTokenProgram: boolean;
  /** Why it refused, when the runtime itself said (refusalCause). `reason` may be a program's own print. */
  cause?: SwapRefusalCause | null;
}

/**
 * Pre-sign simulation of a built swap tx via our RPC proxy. Catches reverting
 * swaps (honeypots, freeze, slippage, insufficient balance) BEFORE the user
 * signs — saving gas. Best-effort: callers should FAIL OPEN if this throws.
 */
export async function simulateSwap(b64Tx: string, signal?: AbortSignal): Promise<SwapSimulation> {
  const res = await fetch(SOLANA_RPC_PROXY_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'simulateTransaction',
      params: [b64Tx, { encoding: 'base64', replaceRecentBlockhash: true, sigVerify: false, commitment: 'processed' }],
    }),
    signal,
  });
  if (!res.ok) throw new Error(`Simulation failed (${res.status})`);
  const json = (await res.json()) as { result?: { value?: { err?: unknown; logs?: string[] } } };
  const value = json.result?.value;
  if (!value) throw new Error('No simulation result');
  if (value.err === null || value.err === undefined) return { ok: true, reason: null, jupiterIncorrectTokenProgram: false };
  return {
    ok: false,
    reason: parseSimError(value.err, value.logs),
    jupiterIncorrectTokenProgram: isJupiterIncorrectTokenProgram(b64Tx, value.err, value.logs),
    cause: refusalCause(b64Tx, value.err, value.logs),
  };
}

// ─── Limit orders (Jupiter Trigger — real on-chain, keeper-filled) ──────────

export interface TriggerOrder {
  orderKey?: string;
  publicKey?: string;
  inputMint?: string;
  outputMint?: string;
  makingAmount?: string;
  takingAmount?: string;
  account?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * Create a limit order. Returns the base64 transaction for the wallet to
 * sign+send (same flow as a swap). v1 ships FEE-OFF — integrator fees need a
 * Jupiter referral-account setup (operator-gated follow-up).
 */
export async function createTriggerOrder(params: {
  inputMint: string;
  outputMint: string;
  maker: string;
  makingAmount: string;
  takingAmount: string;
  expiredAt?: number;
}): Promise<string> {
  const body: Record<string, unknown> = {
    inputMint: params.inputMint,
    outputMint: params.outputMint,
    maker: params.maker,
    payer: params.maker,
    params: {
      makingAmount: params.makingAmount,
      takingAmount: params.takingAmount,
      ...(params.expiredAt ? { expiredAt: String(params.expiredAt) } : {}),
    },
    computeUnitPrice: 'auto',
  };
  const res = await fetch(`${JUPITER_TOKENS_BASE}/trigger/v1/createOrder`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Could not create order (${res.status})`);
  const json = (await res.json()) as { transaction?: string };
  if (!json.transaction) throw new Error('No order transaction returned');
  return checked(json.transaction, {
    kind: 'trigger-create',
    user: params.maker,
    inputMint: params.inputMint,
    outputMint: params.outputMint,
    makingAmount: params.makingAmount,
    takingAmount: params.takingAmount,
    maxPriorityLamports: MAX_PRIORITY_LAMPORTS,
  });
}

/** A wallet's active (unfilled) limit orders. */
export async function getTriggerOrders(user: string, signal?: AbortSignal): Promise<TriggerOrder[]> {
  const res = await fetch(`${JUPITER_TOKENS_BASE}/trigger/v1/getTriggerOrders?user=${user}&orderStatus=active`, {
    headers: { Accept: 'application/json' },
    signal,
  });
  if (!res.ok) throw new Error(`Could not load orders (${res.status})`);
  const json = (await res.json()) as { orders?: TriggerOrder[] };
  return Array.isArray(json.orders) ? json.orders : [];
}

/** Cancel a limit order. Returns the base64 tx for the wallet to sign+send. */
export async function cancelTriggerOrder(maker: string, order: string): Promise<string> {
  const res = await fetch(`${JUPITER_TOKENS_BASE}/trigger/v1/cancelOrder`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ maker, order, computeUnitPrice: 'auto' }),
  });
  if (!res.ok) throw new Error(`Could not cancel order (${res.status})`);
  const json = (await res.json()) as { transaction?: string };
  if (!json.transaction) throw new Error('No cancel transaction returned');
  return checked(json.transaction, { kind: 'trigger-cancel', user: maker, order, maxPriorityLamports: MAX_PRIORITY_LAMPORTS });
}

/** Best-effort extraction of an order's pubkey (the field name varies). */
export function orderKeyOf(o: TriggerOrder): string | null {
  const a = o.account as Record<string, unknown> | undefined;
  if (typeof o.orderKey === 'string') return o.orderKey;
  if (typeof o.publicKey === 'string') return o.publicKey;
  if (a && typeof a.orderKey === 'string') return a.orderKey;
  return null;
}

// ─── DCA (Jupiter Recurring — time-based, keeper-executed) ──────────────────
//
// v1 is TIME-BASED only (recurringType 'time'); the price-based strategy and
// its deposit/withdraw legs are not plumbed — the proxy refuses them. Ships
// FEE-OFF like Trigger: integrator fees need a Jupiter referral-account setup
// (operator-gated follow-up).

export interface RecurringOrder {
  orderKey?: string;
  publicKey?: string;
  inputMint?: string;
  outputMint?: string;
  inDeposited?: string;
  inUsed?: string;
  inWithdrawn?: string;
  inAmountPerCycle?: string;
  cycleFrequency?: string;
  outReceived?: string;
  account?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * Create a time-based DCA order. Returns the base64 transaction for the
 * wallet to sign+send (same flow as a swap). Jupiter deposits `inAmount`
 * up-front and the keeper spends inAmount/numberOfOrders every
 * `intervalSeconds`.
 */
export async function createRecurringOrder(params: {
  user: string;
  inputMint: string;
  outputMint: string;
  /** TOTAL deposit in the input mint's base units, split across all orders. */
  inAmount: string;
  numberOfOrders: number;
  intervalSeconds: number;
}): Promise<string> {
  // Jupiter's time params are JSON numbers (u64 upstream — a string is
  // rejected), so a base-units total past 2^53 would silently lose precision.
  // Refuse it instead of corrupting the deposit.
  const inAmount = Number(params.inAmount);
  if (!Number.isSafeInteger(inAmount) || inAmount <= 0) {
    throw new Error('DCA amount not representable');
  }
  const body: Record<string, unknown> = {
    user: params.user,
    inputMint: params.inputMint,
    outputMint: params.outputMint,
    params: {
      time: {
        inAmount,
        numberOfOrders: params.numberOfOrders,
        interval: params.intervalSeconds,
      },
    },
  };
  const res = await fetch(`${JUPITER_TOKENS_BASE}/recurring/v1/createOrder`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Could not create DCA (${res.status})`);
  const json = (await res.json()) as { transaction?: string };
  if (!json.transaction) throw new Error('No DCA transaction returned');
  return checked(json.transaction, {
    kind: 'recurring-create',
    user: params.user,
    inputMint: params.inputMint,
    outputMint: params.outputMint,
    inAmount: params.inAmount,
    numberOfOrders: params.numberOfOrders,
    intervalSeconds: params.intervalSeconds,
    maxPriorityLamports: MAX_PRIORITY_LAMPORTS,
  });
}

/**
 * A wallet's active time-based DCA orders. `recurringType` and
 * `includeFailedTx` are REQUIRED by the upstream (it 400s without them), and
 * the response array is keyed by the requested type (`time`), not `orders`.
 */
export async function getRecurringOrders(user: string, signal?: AbortSignal): Promise<RecurringOrder[]> {
  const res = await fetch(
    `${JUPITER_TOKENS_BASE}/recurring/v1/getRecurringOrders?user=${user}&orderStatus=active&recurringType=time&includeFailedTx=false`,
    { headers: { Accept: 'application/json' }, signal },
  );
  if (!res.ok) throw new Error(`Could not load DCAs (${res.status})`);
  const json = (await res.json()) as { time?: RecurringOrder[] };
  return Array.isArray(json.time) ? json.time : [];
}

/** Cancel a DCA order. Returns the base64 tx for the wallet to sign+send. */
export async function cancelRecurringOrder(user: string, order: string): Promise<string> {
  const res = await fetch(`${JUPITER_TOKENS_BASE}/recurring/v1/cancelOrder`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ user, order, recurringType: 'time' }),
  });
  if (!res.ok) throw new Error(`Could not cancel DCA (${res.status})`);
  const json = (await res.json()) as { transaction?: string };
  if (!json.transaction) throw new Error('No cancel transaction returned');
  return checked(json.transaction, { kind: 'recurring-cancel', user, order, maxPriorityLamports: MAX_PRIORITY_LAMPORTS });
}

/** Best-effort extraction of a DCA order's pubkey (the field name varies). */
export function recurringOrderKeyOf(o: RecurringOrder): string | null {
  const a = o.account as Record<string, unknown> | undefined;
  if (typeof o.orderKey === 'string') return o.orderKey;
  if (typeof o.publicKey === 'string') return o.publicKey;
  if (a && typeof a.orderKey === 'string') return a.orderKey;
  return null;
}
