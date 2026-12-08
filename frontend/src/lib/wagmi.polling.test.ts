// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WAGMI_CACHE_TIME, WAGMI_CHAINS, WAGMI_POLLING_INTERVAL, WAGMI_TRANSPORTS } from './chains/viemChains';

/**
 * How often each chain's client polls, and how long it reuses a block number, pinned so a library
 * bump cannot move either. viem 2.58 gave Base `blockTime: 200`: its polling default went from
 * 1000 ms to 500 and its cache from 1000 to 100. On 2.56.8 the cache was the polling interval.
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

describe('the clients ask the node as often as they did before viem 2.58', () => {
  it('each configured chain: the interval and the cache wagmi builds its client with', async () => {
    const { createConfig } = await vi.importActual<typeof import('wagmi')>('wagmi');
    const config = createConfig({
      chains: WAGMI_CHAINS,
      transports: WAGMI_TRANSPORTS,
      pollingInterval: WAGMI_POLLING_INTERVAL,
      cacheTime: WAGMI_CACHE_TIME,
    } as never);
    expect(WAGMI_CHAINS.map((c) => c.id)).toEqual(expect.arrayContaining([1, 8453, 4663]));
    for (const chain of WAGMI_CHAINS) {
      const client = config.getClient({ chainId: chain.id });
      expect(client.pollingInterval, `${chain.name} polling`).toBe(MEASURED_ON_2_56_8[chain.id]);
      expect(client.cacheTime, `${chain.name} block-number cache`).toBe(MEASURED_ON_2_56_8[chain.id]);
    }
  });

  it.each([
    ['with a WalletConnect project id', '0'.repeat(32)],
    ['without one (CI, preview builds)', ''],
  ])('wagmi.ts hands createConfig both %s', async (_name, projectId) => {
    vi.stubEnv('VITE_WALLETCONNECT_PROJECT_ID', projectId);
    vi.resetModules();
    const { config } = await import('./wagmi');
    // Equal, not the same object: resetModules gave wagmi.ts its own copy of viemChains.
    const handed = config as unknown as { pollingInterval?: unknown; cacheTime?: unknown };
    expect(handed.pollingInterval).toEqual({ 8453: 1_000 });
    expect(handed.cacheTime).toEqual({ 8453: 1_000 });
  }, 60_000);
});
