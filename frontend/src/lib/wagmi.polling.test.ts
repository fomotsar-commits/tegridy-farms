// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WAGMI_CHAINS, WAGMI_POLLING_INTERVAL, WAGMI_TRANSPORTS } from './chains/viemChains';

/**
 * How often each chain's client polls, pinned so a library bump cannot move it.
 *
 * viem 2.58 gave Base `blockTime: 200`, and a client's default polling interval is derived
 * from its chain's block time, so Base went from every 1000 ms to every 500 ms with no
 * change here. Polling is a read against a free public roster, and a Base block is two
 * seconds. Ethereum, Robinhood Chain and HyperEVM stayed at 4000 across the bump (measured
 * 2026-12-01, viem 2.56.8 and 2.58.8) and are pinned at that too, so a change shows here.
 */
const MEASURED_ON_2_56_8: Record<number, number> = { 1: 4_000, 8453: 1_000, 4663: 4_000, 999: 4_000 };

/** wagmi.ts's createConfig, replaced so the test reads what it was handed. */
vi.mock('wagmi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('wagmi')>()),
  createConfig: (parameters: unknown) => parameters,
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('the clients poll as often as they did before viem 2.58', () => {
  it('each configured chain: the interval wagmi builds its client with', async () => {
    const { createConfig } = await vi.importActual<typeof import('wagmi')>('wagmi');
    const config = createConfig({
      chains: WAGMI_CHAINS,
      transports: WAGMI_TRANSPORTS,
      pollingInterval: WAGMI_POLLING_INTERVAL,
    } as never);
    expect(WAGMI_CHAINS.map((c) => c.id)).toEqual(expect.arrayContaining([1, 8453, 4663]));
    for (const chain of WAGMI_CHAINS) {
      expect(config.getClient({ chainId: chain.id }).pollingInterval, chain.name).toBe(MEASURED_ON_2_56_8[chain.id]);
    }
  });

  it.each([
    ['with a WalletConnect project id', '0'.repeat(32)],
    ['without one (CI, preview builds)', ''],
  ])('wagmi.ts hands createConfig the interval %s', async (_name, projectId) => {
    vi.stubEnv('VITE_WALLETCONNECT_PROJECT_ID', projectId);
    vi.resetModules();
    const { config } = await import('./wagmi');
    // Equal, not the same object: resetModules gave wagmi.ts its own copy of viemChains.
    expect((config as unknown as { pollingInterval?: unknown }).pollingInterval).toEqual({ 8453: 1_000 });
  }, 60_000);
});
