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
