// The swap alarm's rules. Pure: the site's answers in, a verdict per pair out.
// scripts/monitoring/swapBuildWatch.mjs asks the site; .github/workflows/synthetic-monitor.yml
// runs it every 30 minutes.
//
// WHY IT EXISTS. From 2026-10-25 to 2026-12-02 the site refused every swap between two majors
// (SOL, USDC, USDT, staked SOL): the quote asked Jupiter for the 5 bp major-pair fee while the
// builder held the swap to 50 bp, so the site's own check refused every build. Nothing noticed
// for five and a half weeks, because nothing outside a browser ever asked for a quote and built
// a swap with the venue's fee. This does, the way the swap page does, through the production
// site's own /api/jupiter proxy (so the server's Jupiter key is on the path), for three pairs:
//
//   SOL -> USDC     two majors: the fee in USDC at the major rate
//   SOL -> BAYLA    the fee in wrapped SOL at the standard rate
//   BAYLA -> USDC   the fee in USDC at the standard rate
//
// Each is quoted with the fee the site asks for, then built (never signed, never sent) with
// the fee account the site names, for a public wallet that is nobody's here. A pair is:
//   ok       the quote carries the fee, the build pays it into the vault's account, and the
//            site's own check (siteSwapGuard.mjs, the swap page's code) passes the transaction
//   broken   something here proves the swap page cannot offer the swap with its fee
//   unknown  no answer to judge: a network fault, a rate limit (the site's, or Jupiter's,
//            which the proxy turns into a 502 it cannot tell from any other upstream fault),
//            no route, or Vercel's firewall. Never read as broken.
//
// The alarm goes off when a pair is broken in two runs in a row (an unknown run between them
// neither confirms nor clears it), or cannot be read for BLIND_RUNS runs in a row. It is told
// like the price robot's (keeperHeartbeat.mjs notifyPlan): when it starts, when it changes,
// every 6 hours while it lasts, and once when it clears.

import { SOLANA_FEE_BPS_LIVE } from '../../../frontend/src/lib/solanaFeeEnv.ts';
import { VersionedTransaction } from './solanaLite.mjs';

export const LABEL = 'swap-build-alert';

// frontend/src/lib/solana.ts
export const SOL_MINT = 'So11111111111111111111111111111111111111112';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
/** frontend/src/lib/solana.ts SOLANA_MAJOR_PAIR_FEE_BPS, at the live rate the production build is held to. */
export const MAJOR_PAIR_FEE_BPS = Math.min(5, SOLANA_FEE_BPS_LIVE);
// frontend/src/lib/jupiter.ts MAJOR_MINTS: SOL, USDC, USDT and solanaTokenList.ts LST_TOKENS.
const MAJOR_MINTS = new Set([
  SOL_MINT,
  USDC_MINT,
  USDT_MINT,
  'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn',
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',
  'bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1',
  '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm',
]);
// The vault's fee account for each fee mint: the rows frontend/src/lib/solana/feeRowsRegistry.test.ts
// pins to the swap builder's own derivation.
const FEE_ROWS = { [SOL_MINT]: 'cpswap-fee-receiver-wsol-ata', [USDC_MINT]: 'squads-vault-usdc-ata', [USDT_MINT]: 'squads-vault-usdt-ata' };

/** The swap page's defaults (frontend/src/pages/SolanaSwapPage.tsx): 0.5% slippage, "Fast". */
export const SLIPPAGE_BPS = 50;
export const PRIORITY_LEVEL = 'high';
/** frontend/src/lib/jupiter.ts MAX_PRIORITY_LAMPORTS. */
export const MAX_PRIORITY_LAMPORTS = 5_000_000;
/**
 * The wallet the swaps are built for: the public exchange wallet the site's Jupiter check was
 * proven on (frontend/src/lib/solana/swap/__fixtures__/jupiterLive.ts LIVE_USER). Not the
 * owner's, not the venue's; nothing is ever signed for it.
 */
export const PROBE_USER = '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9';
/** frontend/src/lib/solana.ts JUPITER_PROXY_BASE. */
export const QUOTE_PATH = '/api/jupiter/swap/v1/quote';
export const SWAP_PATH = '/api/jupiter/swap/v1/swap';

/** The site's Jupiter key is a free one, about one call a second for the whole site: two seconds apart, one at a time, six at most. */
export const CALL_GAP_MS = 2000;
export const MAX_CALLS = 6;
export const BROKEN_RUNS = 2;
/** Six hours at one run every 30 minutes. */
export const BLIND_RUNS = 12;
/** An older memory (the job's cache) is not the run before this one. */
export const MEMORY_FRESH_MS = 3 * 3600 * 1000;

/** What the probe needs from frontend/scripts/addresses.json. Throws on a missing row: a probe with no expectation proves nothing. */
export function readRegistry(json) {
  const rows = new Map((json?.solana ?? []).filter((r) => r?.id && r?.address).map((r) => [r.id, r.address]));
  const row = (id) => {
    const a = rows.get(id);
    if (!a) throw new Error(`frontend/scripts/addresses.json has no solana row "${id}"`);
    return a;
  };
  const feeAccounts = {};
  for (const [mint, id] of Object.entries(FEE_ROWS)) feeAccounts[mint] = { id, address: row(id) };
  return { vault: row('squads-vault'), bayla: row('bayla-mint'), feeAccounts };
}

/** frontend/src/lib/jupiter.ts pickFeeMint, ExactIn: USDC, then USDT, then wrapped SOL, on either side. */
export function feeMintFor(inputMint, outputMint) {
  const legs = [inputMint, outputMint];
  if (legs.includes(USDC_MINT)) return USDC_MINT;
  if (legs.includes(USDT_MINT)) return USDT_MINT;
  if (legs.includes(SOL_MINT)) return SOL_MINT;
  return null;
}

/** frontend/src/lib/jupiter.ts platformFeeBpsFor. */
export function feeBpsFor(inputMint, outputMint) {
  return inputMint !== outputMint && MAJOR_MINTS.has(inputMint) && MAJOR_MINTS.has(outputMint) ? MAJOR_PAIR_FEE_BPS : SOLANA_FEE_BPS_LIVE;
}

/**
 * The three swaps, with the fee each must carry. Amounts are small: 0.01 SOL, and for BAYLA ->
 * USDC what that 0.01 SOL was just quoted to buy (`amountFrom`), else about as much.
 */
export function probePairs(registry) {
  const pair = (id, label, inputMint, outputMint, amount, amountFrom = null) => {
    const feeMint = feeMintFor(inputMint, outputMint);
    const account = registry.feeAccounts[feeMint];
    return { id, label, inputMint, outputMint, amount, amountFrom, feeBps: feeBpsFor(inputMint, outputMint), feeMint, feeAccount: account.address, feeAccountId: account.id };
  };
  return [
    pair('sol-usdc', 'SOL → USDC', SOL_MINT, USDC_MINT, '10000000'),
    pair('sol-bayla', 'SOL → BAYLA', SOL_MINT, registry.bayla, '10000000'),
    pair('bayla-usdc', 'BAYLA → USDC', registry.bayla, USDC_MINT, '1500000000', 'sol-bayla'),
  ];
}

/** The quote request frontend/src/lib/jupiter.ts getQuote sends for this pair, path and query. */
export function quotePath(pair, amount) {
  const qs = new URLSearchParams({
    inputMint: pair.inputMint,
    outputMint: pair.outputMint,
    amount,
    slippageBps: String(SLIPPAGE_BPS),
    swapMode: 'ExactIn',
    restrictIntermediateTokens: 'true',
    instructionVersion: 'V2',
  });
  qs.set('platformFeeBps', String(pair.feeBps));
  return `${QUOTE_PATH}?${qs.toString()}`;
}

/** The body frontend/src/lib/jupiter.ts buildSwapTransaction posts for this quote. */
export function swapBody(quote, pair) {
  return {
    quoteResponse: quote,
    userPublicKey: PROBE_USER,
    wrapAndUnwrapSol: true,
    dynamicComputeUnitLimit: true,
    prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: MAX_PRIORITY_LAMPORTS, priorityLevel: PRIORITY_LEVEL } },
    feeAccount: pair.feeAccount,
  };
}

/** What buildSwapTransaction holds Jupiter's transaction to (its `checked` call). */
export function siteExpectation(quote, pair) {
  return { kind: 'swap', user: PROBE_USER, quote, feeBps: pair.feeBps, feeAccount: pair.feeAccount, maxPriorityLamports: MAX_PRIORITY_LAMPORTS };
}

/**
 * What an answer from the site says before its content is read. Null for a 200 with JSON in
 * it. `a` is { status (null when nothing answered), mitigated (Vercel's firewall header),
 * type (content-type), body (parsed JSON, or undefined), error }.
 */
export function answerProblem(a, what) {
  const unknown = (why) => ({ status: 'unknown', why });
  if (a.mitigated) return unknown(`Vercel's firewall stopped the ${what} (x-vercel-mitigated), so this run asked nothing more`);
  if (a.status === null) return unknown(`the ${what} got no answer (${a.error ?? 'network error'})`);
  if (a.status === 200) {
    if (a.body !== undefined) return null;
    return /text\/html/i.test(a.type ?? '')
      ? { status: 'broken', why: `the ${what} was answered with a web page, not Jupiter's JSON: the site's /api/jupiter route is not serving it` }
      : unknown(`the ${what} was answered 200 with something that is not JSON`);
  }
  if (a.status === 404 && a.body?.code === 'NO_ROUTE') return unknown(`Jupiter found no route for the ${what}`);
  if (a.status === 429) return unknown(`the site's rate limit turned the ${what} away (HTTP 429)`);
  if (a.status === 403) return unknown(`the site refused the probe's ${what} (HTTP 403)`);
  if (a.status === 502) return unknown(`Jupiter refused or failed the ${what} behind the site's proxy (HTTP 502: the proxy does not say which, and Jupiter's rate limit looks the same)`);
  if (a.status >= 500) return unknown(`the site answered the ${what} with HTTP ${a.status}`);
  return { status: 'broken', why: `the site's proxy refused the ${what} the swap page sends (HTTP ${a.status})` };
}

/** The quote's verdict, and the quote itself when it may be built. */
export function judgeQuote(a, pair) {
  const p = answerProblem(a, 'quote');
  if (p) return { ...p, quote: null };
  const q = a.body;
  if (!q || typeof q !== 'object' || q.inputMint !== pair.inputMint || q.outputMint !== pair.outputMint) {
    return { status: 'broken', why: 'the quote that came back is not for the pair asked', quote: null };
  }
  const bps = typeof q.platformFee?.feeBps === 'number' ? q.platformFee.feeBps : 0;
  if (bps === 0) return { status: 'broken', why: `Jupiter's quote carries no venue fee (the site asked for ${pair.feeBps} bp)`, quote: null };
  if (bps !== pair.feeBps) return { status: 'broken', why: `Jupiter's quote carries a ${bps} bp venue fee, not the ${pair.feeBps} bp the site asked for`, quote: null };
  return { status: 'ok', why: null, quote: q, facts: `quote carries ${bps} bp` };
}

const JUPITER_SWAP_PROGRAM = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
const ROUTE_V2 = 'bb64facc31c4af14';
const SHARED_ACCOUNTS_ROUTE_V2 = 'd19853937cfed8e9';

/**
 * The venue fee a built swap actually charges, read from its one Jupiter instruction (the
 * layout jupiterTxGuard.ts reads: fee bps after the amounts, the fee account at 10, or 12 on a
 * shared-accounts route). Null when there is no single readable swap. `account` is null when
 * the fee is 0 or the account comes from a lookup table.
 */
export function readSwapFee(b64) {
  try {
    const m = VersionedTransaction.deserialize(Buffer.from(b64, 'base64')).message;
    const keys = m.staticAccountKeys.map((k) => k.toBase58());
    const swaps = m.compiledInstructions.filter((ix) => keys[ix.programIdIndex] === JUPITER_SWAP_PROGRAM);
    if (swaps.length !== 1) return null;
    const { data, accountKeyIndexes } = swaps[0];
    const disc = Buffer.from(data.subarray(0, 8)).toString('hex');
    const shared = disc === SHARED_ACCOUNTS_ROUTE_V2;
    if (!shared && disc !== ROUTE_V2) return null;
    const at = (shared ? 9 : 8) + 18;
    if (data.length < at + 2) return null;
    const bps = data[at] | (data[at + 1] << 8);
    const slot = accountKeyIndexes[shared ? 12 : 10];
    return { bps, account: bps > 0 && slot !== undefined && slot < keys.length ? keys[slot] : null };
  } catch {
    return null;
  }
}

const short = (a) => (a ? `${a.slice(0, 8)}…` : 'an account it does not name');

/**
 * The build's verdict. `check` is the site's own check (siteSwapGuard.mjs loadSiteSwapCheck):
 * the transaction is held to exactly what the swap page holds it to before a wallet sees it.
 */
export function judgeBuild(a, pair, quote, check) {
  const p = answerProblem(a, 'build');
  if (p) return p;
  const tx = a.body?.swapTransaction;
  if (typeof tx !== 'string' || tx === '') return { status: 'broken', why: 'Jupiter built no transaction (the swap page stops at "No swap transaction returned")' };
  const fee = readSwapFee(tx);
  const built = !fee ? 'a swap this check cannot read' : fee.bps === 0 ? 'no venue fee' : `a ${fee.bps} bp fee into ${fee.account ?? 'an account from a lookup table'}`;
  const wanted = `${pair.feeBps} bp into the vault's ${pair.feeAccountId} ${pair.feeAccount}`;
  const feeRight = !!fee && fee.bps === pair.feeBps && fee.account === pair.feeAccount;
  const refusal = check.refusal(tx, siteExpectation(quote, pair));
  if (refusal) {
    return { status: 'broken', why: `the site's own check refuses Jupiter's transaction ("${refusal}"), so every swap of this pair fails on the site. Built with ${built}; the site expects ${wanted}` };
  }
  if (!feeRight) return { status: 'broken', why: `MONEY LEAK: the site's own check passes a swap built with ${built}, not ${wanted}` };
  return { status: 'ok', why: null, facts: `built with ${fee.bps} bp into ${short(fee.account)} (${pair.feeAccountId}), and the site's own check passes it` };
}

/**
 * What the next run remembers (the job's cache): per pair, how many runs in a row it was
 * broken, and how many it could not be read. An unknown run keeps the broken count as it was.
 */
export function nextMemory(previous, results, now, freshMs = MEMORY_FRESH_MS) {
  const fresh = previous && typeof previous === 'object' && Number.isFinite(previous.at) && now - previous.at <= freshMs && previous.pairs && typeof previous.pairs === 'object';
  const before = fresh ? previous.pairs : {};
  const count = (n) => (Number.isInteger(n) && n >= 0 ? n : 0);
  const pairs = {};
  for (const r of results) {
    const p = before[r.id] ?? {};
    if (r.status === 'ok') pairs[r.id] = { broken: 0, blind: 0 };
    else if (r.status === 'broken') pairs[r.id] = { broken: count(p.broken) + 1, blind: 0, why: r.why };
    else pairs[r.id] = { broken: count(p.broken), blind: count(p.blind) + 1, ...(typeof p.why === 'string' ? { why: p.why } : {}) };
  }
  return { v: 1, at: now, pairs };
}

/**
 * The alarm, as sorted keys: `broken:<pair>` from BROKEN_RUNS broken runs in a row,
 * `blind:<pair>` from BLIND_RUNS unread runs in a row. An alarm the open issue already
 * carries (`previousKeys`) also holds until that pair reads ok, so a lost cache cannot clear it.
 */
export function alarmKeys(memory, results, previousKeys = [], { brokenRuns = BROKEN_RUNS, blindRuns = BLIND_RUNS } = {}) {
  const keys = new Set();
  for (const [id, m] of Object.entries(memory.pairs)) {
    if (m.broken >= brokenRuns) keys.add(`broken:${id}`);
    if (m.blind >= blindRuns) keys.add(`blind:${id}`);
  }
  const now = new Map(results.map((r) => [r.id, r.status]));
  for (const k of previousKeys) {
    const [kind, id] = k.split(':');
    const s = now.get(id);
    if (kind === 'broken' && (s === 'broken' || s === 'unknown')) keys.add(k);
    if (kind === 'blind' && s === 'unknown') keys.add(k);
  }
  return [...keys].sort();
}

/** One line per pair, as the run log and the alarm say it. */
export function pairLine(r) {
  return `${r.label}: ${r.status.toUpperCase()}${r.status === 'ok' ? ` (${r.facts})` : ` - ${r.why}`}`;
}

/** What Telegram and the issue say. */
export function alertText({ kind, keys, results, memory, runUrl, site }) {
  const byId = new Map(results.map((r) => [r.id, r]));
  if (kind === 'recovered') {
    return [`Swaps on ${site} build with the venue's fee again.`, ...results.map((r) => `- ${pairLine(r)}`), runUrl ?? ''].filter(Boolean).join('\n');
  }
  const lines = keys.map((k) => {
    const [kind2, id] = k.split(':');
    const r = byId.get(id);
    const label = r?.label ?? id;
    const m = memory.pairs[id] ?? {};
    if (kind2 === 'blind') return `- ${label}: could not be checked for ${m.blind ?? BLIND_RUNS} runs in a row (${Math.round(((m.blind ?? BLIND_RUNS) * 30) / 60)} h). Last answer: ${r?.why ?? 'none'}. This is not a reading of the swap.`;
    if (r?.status === 'broken') return `- ${label}: ${r.why}`;
    return `- ${label}: broken at its last reading (${m.why ?? 'an earlier run'}); this run could not read it (${r?.why ?? 'not asked'}).`;
  });
  const others = results.filter((r) => !keys.some((k) => k.endsWith(`:${r.id}`))).map((r) => `- ${pairLine(r)}`);
  const head = keys.some((k) => k.startsWith('broken:'))
    ? `Swaps on ${site} cannot be built with the venue's fee`
    : `The swap check of ${site} has had no answer it could judge`;
  return [
    `${head}${kind === 'reminder' ? ' (still)' : ''}:`,
    ...lines,
    ...(others.length ? ['Other pairs:', ...others] : []),
    runUrl ?? '',
  ]
    .filter(Boolean)
    .join('\n');
}
