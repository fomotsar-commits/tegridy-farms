// Where the queued-changes panel is mounted on the pool pages, and the one line a pool keeps on
// screen outside its Risks drop-down. The panel sits in the swap pool's Risks, in the swap Add
// review's Risks, and in the range pool's Risks, beside the deposit and on its review (the last
// screen before one). When something loud is queued, and only then, a warning with the earliest
// time it can run sits outside the drop-down (owner's rule: warnings stay visible): beside the range
// deposit in its Risks block, and above the swap Add form in the section (SheetVaultQueue.test.tsx
// pins that one, on every branch). The trust pages' card is pinned in src/pages/solanaVenueMounts.test.tsx.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { __resetVaultQueueStore, utc } from '../../../lib/solana/vaultQueue';
import { LpDisclosure } from '../lp/SolanaLpSection';
import type { ReactElement } from 'react';
import { RangeRisks } from '../range/RangeRisks';
import { LpReviewDisclosure } from '../lp/LpDisclosures';

vi.mock('../../../../api/_lib/ratelimit.js', () => ({ checkRateLimit: vi.fn(async () => true), checkGlobalLimit: vi.fn(async () => true), takeGlobalToken: vi.fn(async () => true) }));
vi.mock('../../ArtImg', () => ({ ArtImg: () => null }));

const NOW = Date.parse('2026-12-07T21:00:00Z');
let QUIET: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let LOUD: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeAll(async () => {
  const { readVaultQueue, __resetVaultQueue, describeConfigAction } = await import('../../../../api/_lib/vault-queue.js');
  const { chain } = await import('../../../../api/__tests__/__fixtures__/vault-queue/chain.js');
  __resetVaultQueue();
  QUIET = JSON.parse(JSON.stringify(await readVaultQueue({ fetchImpl: chain().fetchImpl, env: { SOLANA_RPC_URL: 'https://rpc.test' }, nowMs: () => NOW })));
  // #39's place holds a cut of the wait to nothing, approved, its own wait ending in an hour.
  const { targets: _t, ...cut } = describeConfigAction({ tag: 3, newTimeLock: 0 });
  LOUD = JSON.parse(JSON.stringify(QUIET));
  LOUD.queued = [{ ...LOUD.queued[2], type: 'config', actions: [cut], blocked_by: [], runnable_at: NOW / 1000 + 3_600 }];
});

function serve(body: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
}

beforeEach(() => {
  __resetVaultQueueStore();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const PROGRAM = 'EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT';
// [the mount, whether it draws the line itself]: the swap pool's line is the section's, above its Add form.
const MOUNTS: Record<string, [() => ReactElement, boolean]> = {
  'the swap pool Risks (Pools)': [() => <LpDisclosure programId={PROGRAM} />, false],
  "the swap pool Risks (the home page's card)": [() => <LpDisclosure programId={PROGRAM} bare />, false],
  'the swap Add review': [() => <LpReviewDisclosure kind="add" origin="standard" />, false],
  'the swap opening review': [() => <LpReviewDisclosure kind="create" />, false],
  'the range pool Risks, beside the deposit': [() => <RangeRisks />, true],
  'the range pool Risks, on the review': [() => <RangeRisks reviewing />, true],
};

describe.each(Object.entries(MOUNTS))('%s', (_name, [draw, drawsLine]) => {
  it('holds the panel inside its Risks drop-down; a quiet queue puts nothing outside it', async () => {
    serve(QUIET);
    const { container } = render(draw());
    await screen.findByText(/changes queued in the vault/);
    const panel = container.querySelector('[data-testid="vault-queue"]');
    expect(panel?.closest('details')).not.toBeNull();
    expect(container.querySelector('[data-testid="vault-queue-warning"]')).toBeNull();
  });

  it.runIf(!drawsLine)('with something loud queued, the list says so inside; the line is drawn above the Add form, not here', async () => {
    serve(LOUD);
    const { container } = render(draw());
    await screen.findByText(/Includes a change to the vault's keys or rules/);
    expect(container.querySelector('[data-testid="vault-queue"]')?.closest('details')).not.toBeNull();
    expect(container.querySelector('[data-testid="vault-queue-warning"]')).toBeNull();
  });

  it.runIf(drawsLine)('with something loud queued, one amber line outside the drop-down says what and when it can run', async () => {
    serve(LOUD);
    const { container } = render(draw());
    const warning = await screen.findByTestId('vault-queue-warning');
    expect(warning.closest('details')).toBeNull();
    expect(warning).toHaveAttribute('data-tone', 'amber');
    expect(warning).toHaveTextContent(`Queued in the team's vault: a change to the vault's keys or rules, or to who holds a key or collects a fee. It can run from ${utc(NOW / 1000 + 3_600)}.`);
    expect(container.querySelectorAll('[data-testid="vault-queue-warning"]')).toHaveLength(1);
  });
});
