// EVERY RECEIPT WAIT READS THE REVERT WHERE WAGMI PUTS IT.
//
// @wagmi/core's waitForTransactionReceipt THROWS on `status === 'reverted'` (it
// replays the tx to recover a reason and throws that), so a genuine revert
// reaches `useWaitForTransactionReceipt()` as `isError`, never as `isSuccess`
// with a reverted `data`. Measured 2026-09-17 against the installed wagmi; the
// table is in lib/txErrors.ts and the real library is pinned by
// lib/txErrors.receipt.test.ts.
//
// Until then some 26 consumers derived a revert as
// `isSuccess && receipt.status !== 'success'`, a shape wagmi 3 never produces.
// Every one of those revert branches was dead. A real revert did whatever the
// surface's `isError` path did — usually nothing: silent, or a step latched on
// "Confirming on-chain…" until a reload (CurveTradePanel, CurveCreatorClaim, the
// NFT AMM's approval step), or "pending" for good (the bungalow pools). And the
// few that did read `isError` called an UNREADABLE receipt "failed".
//
// The rule pinned here is structural, so it also covers the legs no render test
// here reaches (offer and loan cards behind a tab and a data load): in every
// source file, each receipt wait is matched by a call into the split —
// `receiptOutcome()`, `useReceiptOutcome()` or `isRevertedReceiptError()` —
// which are the only readers that tell a revert from an unreadable receipt.
// A file that adds a wait without one fails here, and says which.
//
// AND EVERY WAIT RECORDS WHY ITS TRANSACTION WAS REPLACED. When the wallet
// replaces a pending tx at its nonce, viem resolves the wait with the
// REPLACEMENT's receipt (a cancel's says success) and says why only through
// `onReplaced`. receiptOutcome() needs that reason to tell a speed-up (the same
// call, which ran) from a cancel (which did not); without it every speed-up
// reads as "replaced". So each `useWaitForTransactionReceipt(` call passes
// `onReplaced: noteReplacement`, checked per call, not per file.

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { code as withoutComments } from '../test/sourceCode';

const SRC = join(process.cwd(), 'src');

function walk(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (/\.(tsx?|jsx?)$/.test(e.name) && !/\.test\./.test(e.name)) acc.push(p);
  }
  return acc;
}

/** Source with comments removed (test/sourceCode.ts): a comment that NAMES a call is not the call, and no comment hides one. */
const code = (path: string): string => withoutComments(readFileSync(path, 'utf8'));

const count = (src: string, re: RegExp) => (src.match(re) ?? []).length;

describe('the fence reads code, not comments', () => {
  // A `//` line that names `/*` (41 files open with "any @solana/* import") is a line comment
  // and nothing more. Read block comments first and it opens one that runs to the next `*/`,
  // and a receipt wait inside that stretch is never counted (island answer thirty-three, §3).
  it('a // line that names /* hides no receipt wait', () => {
    const src = "// any @solana/* import\nconst r = useWaitForTransactionReceipt({ hash });\n/* a note */\n";
    expect(count(withoutComments(src), WAIT)).toBe(1);
  });
  it('a comment that names a wait is still not one', () => {
    expect(count(withoutComments('// useWaitForTransactionReceipt(\n/* useWaitForTransactionReceipt( */\n'), WAIT)).toBe(0);
  });
});

const WAIT = /\buseWaitForTransactionReceipt\(/g;
const SPLIT = /\b(?:receiptOutcome|useReceiptOutcome|isRevertedReceiptError)\(/g;
// The dead derivation itself: a revert read off a receipt that was "fetched".
const DEAD_REVERT = /(?:Fetched|isSuccess)\s*&&\s*!!\s*[\w.]+\s*&&\s*[\w.]+\.status\s*!==\s*'success'/g;

/** The argument text of every `useWaitForTransactionReceipt(...)` call in `src`. */
function waitCalls(src: string): string[] {
  const calls: string[] = [];
  for (let i = src.indexOf('useWaitForTransactionReceipt('); i >= 0; i = src.indexOf('useWaitForTransactionReceipt(', i + 1)) {
    let depth = 0;
    let j = i + 'useWaitForTransactionReceipt'.length;
    do {
      if (src[j] === '(') depth++;
      else if (src[j] === ')') depth--;
      j++;
    } while (depth > 0 && j < src.length);
    calls.push(src.slice(i, j));
  }
  return calls;
}

const consumers = walk(SRC)
  .filter((f) => !f.endsWith(join('lib', 'txErrors.ts')))
  .map((f) => ({ file: relative(SRC, f).replace(/\\/g, '/'), src: code(f) }))
  .filter(({ src }) => count(src, WAIT) > 0);

describe('every useWaitForTransactionReceipt consumer reads the thrown revert', () => {
  it('finds the consumers (a scan that matched nothing would pass vacuously)', () => {
    expect(consumers.length).toBeGreaterThan(20);
  });

  it('matches every receipt wait in a file with a call into the revert/unreadable split', () => {
    const short = consumers
      .map(({ file, src }) => ({ file, waits: count(src, WAIT), splits: count(src, SPLIT) }))
      .filter(({ waits, splits }) => splits < waits)
      .map(({ file, waits, splits }) => `${file}: ${waits} receipt wait(s), ${splits} split call(s)`);
    expect(short, 'these files read a receipt wait without telling a revert from an unreadable receipt').toEqual([]);
  });

  it('passes onReplaced: noteReplacement on every receipt wait', () => {
    const missing = consumers.flatMap(({ file, src }) =>
      waitCalls(src)
        .filter((call) => !/\bonReplaced:\s*noteReplacement\b/.test(call))
        .map((call) => `${file}: ${call.replace(/\s+/g, ' ').slice(0, 90)}`),
    );
    expect(
      missing,
      'these waits never learn WHY a replaced tx was replaced, so a speed-up reads as a cancel',
    ).toEqual([]);
  });

  it('passes timeout: RECEIPT_WAIT_TIMEOUT_MS on every receipt wait', () => {
    const unbounded = consumers.flatMap(({ file, src }) =>
      waitCalls(src)
        .filter((call) => !/\btimeout:\s*RECEIPT_WAIT_TIMEOUT_MS\b/.test(call))
        .map((call) => `${file}: ${call.replace(/\s+/g, ' ').slice(0, 90)}`),
    );
    expect(
      unbounded,
      "wagmi's timeout defaults to 0, and viem 2.58 keeps polling for a mined receipt the node cannot answer: these waits never end",
    ).toEqual([]);
  });

  it("puts the watch for a mined receipt that reads as nothing on the app's wagmi config", () => {
    const wagmi = code(join(SRC, 'lib', 'wagmi.ts'));
    expect(wagmi).toMatch(/\bexport const config = watchReceiptWaits\(buildConfig\(\)\)/);
  });

  it("gives the app's query client the retry rule that does not run a timed-out wait again", () => {
    const app = code(join(SRC, 'App.tsx'));
    expect(app).toMatch(/\bretry:\s*retryUnlessReceiptTimedOut\b/);
    expect(app).not.toMatch(/\bretry:\s*\d/);
  });

  it('derives no revert from `isSuccess && receipt.status !== "success"` alone', () => {
    const dead = consumers
      .filter(({ src }) => count(src, DEAD_REVERT) > 0)
      .map(({ file, src }) => `${file}: ${count(src, DEAD_REVERT)}`);
    expect(dead, 'wagmi never delivers a reverted receipt on isSuccess; this branch cannot fire').toEqual([]);
  });
});

// AND NO WARNING SAYS "IF IT LANDED" TWICE. surfaceUnconfirmedTx (lib/txErrors.ts) writes
// "before you send it again: if it landed, " ahead of each call site's repeat cost.
describe('an unread warning says "if it landed" once', () => {
  it('no repeat cost opens with the words surfaceUnconfirmedTx already writes', () => {
    const doubled = walk(SRC)
      .filter((f) => /['"`]if it landed\b/i.test(code(f)))
      .map((f) => relative(SRC, f).replace(/\\/g, '/'));
    expect(doubled, 'these files open a sentence with "if it landed", which the warning says itself').toEqual([]);
  });
});

// AND A DIRECT WAIT GETS THE SAME SPLIT.
//
// `publicClient.waitForTransactionReceipt` (viem, called directly, not through the
// hook) RETURNS a reverted receipt and rejects only when it read none, and a replaced
// transaction resolves it with the replacement's receipt (a cancel's says success).
// Until 2026-10-03 eleven such waits passed no `onReplaced` and never compared the
// hash: a cancelled DCA swap was counted, a cancelled limit-order swap marked filled,
// a cancelled stop-loss registration called "registered". So a direct wait or re-read
// is allowed in exactly one place, lib/txErrors.ts's waitForReceiptOutcome() and
// readReceiptOutcome(), which pass onReplaced and route the receipt through
// receiptOutcome(). Anything else that reads a receipt by hash is named below with
// the reason it is not a wait on a transaction the surface sent.
const DIRECT_WAIT = /\bwaitForTransactionReceipt\s*\(/g;
const DIRECT_READ = /\bgetTransactionReceipt\s*\(/g;
const DIRECT_HELPER = /\b(?:waitForReceiptOutcome|readReceiptOutcome)\(/g;
const HELPERS_FILE = 'lib/txErrors.ts';
/** Under every wait, not beside one: it hands viem's waiter the caller's own parameters (pinned by lib/minedUnread.test.ts). */
const WATCH_FILE = 'lib/minedUnread.ts';

/** Receipt reads that are not a wait on the surface's own transaction. */
const READS_NOT_WAITS: Record<string, string> = {
  'lib/launcher/birthPlates.ts':
    "reads a launch transaction's receipt (anyone's) to show its plates; a failed read renders as unreadable",
  'lib/launcher/notifyBirth.ts':
    'reads only the block a confirmed launch landed in; a failed read queues nothing',
  'nakamigos/components/TransactionProgress.jsx':
    'ethers, re-reading a receipt its caller already waited for through waitForTxOutcome() (nakamigos/lib/txOutcome.js), which tells a speed-up, a cancel and an unread receipt apart; a read that fails here only polls again',
};

const sources = walk(SRC).map((f) => ({ file: relative(SRC, f).replace(/\\/g, '/'), src: code(f) }));

describe('every direct receipt wait goes through the one split', () => {
  it('finds the direct callers (a scan that matched nothing would pass vacuously)', () => {
    const callers = sources.filter(({ src }) => count(src, DIRECT_HELPER) > 0).map(({ file }) => file);
    expect(callers.length).toBeGreaterThanOrEqual(8);
  });

  it('calls waitForTransactionReceipt directly nowhere but the helper', () => {
    const direct = sources
      .filter(({ file, src }) => file !== HELPERS_FILE && file !== WATCH_FILE && count(src, DIRECT_WAIT) > 0)
      .map(({ file, src }) => `${file}: ${count(src, DIRECT_WAIT)}`);
    expect(direct, 'use waitForReceiptOutcome() from lib/txErrors.ts: it passes onReplaced and checks the hash').toEqual([]);
  });

  it('reads a receipt by hash nowhere but the helper and the named reads', () => {
    const reads = sources
      .filter(({ file, src }) => file !== HELPERS_FILE && file !== WATCH_FILE && !(file in READS_NOT_WAITS) && count(src, DIRECT_READ) > 0)
      .map(({ file }) => file);
    expect(reads, 'use readReceiptOutcome() from lib/txErrors.ts, or name the read and why it is not a wait').toEqual([]);
  });

  it('names no read that is no longer there (a stale exemption hides the next one)', () => {
    const stale = Object.keys(READS_NOT_WAITS).filter(
      (file) => count(sources.find((s) => s.file === file)?.src ?? '', DIRECT_READ) === 0,
    );
    expect(stale).toEqual([]);
  });

  it("the helper's own wait passes timeout: DIRECT_RECEIPT_TIMEOUT_MS, shorter than a screen's: a handler is awaiting it", () => {
    const helper = sources.find(({ file }) => file === HELPERS_FILE)?.src ?? '';
    const real = /\bclient\.waitForTransactionReceipt\(\{[^}]*\}\)/.exec(helper)?.[0] ?? '';
    expect(real).toMatch(/\btimeout:\s*DIRECT_RECEIPT_TIMEOUT_MS\b/);
  });

  it("the helper's own wait passes onReplaced: noteReplacement, and its receipts go through receiptOutcome()", () => {
    const helper = sources.find(({ file }) => file === HELPERS_FILE)?.src ?? '';
    const calls: string[] = [];
    for (let i = helper.search(DIRECT_WAIT); i >= 0; ) {
      const open = helper.indexOf('(', i);
      let depth = 0;
      let j = open;
      do {
        if (helper[j] === '(') depth++;
        else if (helper[j] === ')') depth--;
        j++;
      } while (depth > 0 && j < helper.length);
      calls.push(helper.slice(i, j));
      const next = helper.slice(j).search(DIRECT_WAIT);
      i = next < 0 ? -1 : j + next;
    }
    // One match is the method signature in the client type, the other is the call.
    const real = calls.filter((c) => /^waitForTransactionReceipt\s*\(\s*\{/.test(c));
    expect(real.length).toBe(1);
    expect(real[0]).toMatch(/\bonReplaced:\s*noteReplacement\b/);
    const directOutcome = /function directOutcome[\s\S]*?\n}/.exec(helper)?.[0] ?? '';
    expect(directOutcome).toMatch(/\breceiptOutcome\(/);
  });
});
