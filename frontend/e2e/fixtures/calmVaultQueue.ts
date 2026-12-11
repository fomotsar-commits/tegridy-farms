/**
 * A calm day at /api/vault-queue, for specs written for the calm page (e2e/word-budget.spec.ts,
 * e2e/door-lands.spec.ts). Without an answer the page says, rightly, that the vault could not be
 * read, and those specs then count a line and a jump a calm day never has (CI, 2026-12-11).
 *
 * The answer is the server's own reader on the recorded mainnet bytes (api/__tests__/__fixtures__/
 * vault-queue, 2026-12-07: three approved proposals, nothing loud), so it cannot drift from the
 * route's shape. Dated as read when it is served: a calm read is a fresh one.
 */
import type { Page } from '@playwright/test';

let calm: Promise<Record<string, unknown>> | null = null;

/** The reader's answer on the recorded bytes, made once per worker. */
export function calmVaultQueueAnswer(): Promise<Record<string, unknown>> {
  calm ??= (async () => {
    const { readVaultQueue, __resetVaultQueue } = await import('../../api/_lib/vault-queue.js');
    const { chain, FX_CLOCK_MS } = await import('../../api/__tests__/__fixtures__/vault-queue/chain.js');
    __resetVaultQueue();
    const answer = await readVaultQueue({ fetchImpl: chain().fetchImpl, env: { SOLANA_RPC_URL: 'https://rpc.test' }, nowMs: () => FX_CLOCK_MS, mayRefresh: async () => true });
    return JSON.parse(JSON.stringify(answer)) as Record<string, unknown>;
  })();
  return calm;
}

/** Answers the page's vault read with that calm day. Register it after any catch-all `**\/api/**` route. */
export async function answerVaultQueueCalm(page: Page): Promise<void> {
  const body = await calmVaultQueueAnswer();
  await page.route('**/api/vault-queue*', (route) => {
    const now = Date.now();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...body, read_at: now, programs_read_at: now }) });
  });
}

/**
 * The loudest day the team's vault can give a page: its one line at its longest, "Queued in the
 * vault: an instruction this page cannot name, and 4 more." (13 words), beside a wait cut to nothing
 * and a program that differs, which its drop-down says in full. Built from the calm day, so it keeps
 * the route's shape.
 */
export async function loudestVaultQueueAnswer(): Promise<Record<string, unknown>> {
  const b = JSON.parse(JSON.stringify(await calmVaultQueueAnswer())) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const base = b.queued[2];
  const live = { blocked_by: [], can_still_run: true, why_not: null, runnable_at: Math.floor(Date.now() / 1000) + 3_600 };
  b.queued = [
    { ...base, ...live, type: 'unreadable', actions: [], why_unreadable: 'it holds no instruction' },
    { ...base, ...live, actions: ['upgrade', 'keys', 'switches', 'fees'].map((kind) => ({ ...base.actions[0], kind })) },
  ];
  b.multisig = { ...b.multisig, time_lock_secs: 0, matches_registry: false, problems: ['There is no wait after approval. Our record says 48 hours.'] };
  b.programs[0] = { ...b.programs[0], matches_registry: false, problems: ['Its upgrade key differs from our record.'] };
  return b;
}
