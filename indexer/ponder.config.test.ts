import { describe, expect, it, vi } from "vitest";

// CI installs no indexer packages: ci.yml's "EVM indexer unit tests" step runs
// frontend's vitest with --root ../indexer. So the config's two imports are
// stubbed with just enough to build the object it hands Ponder.
vi.mock("ponder", () => ({ createConfig: (c: unknown) => c, factory: (f: unknown) => f }));
vi.mock("viem", () => ({
  fallback: (transports: unknown[]) => ({ fallback: transports }),
  http: (url?: string) => ({ http: url }),
  parseAbiItem: (signature: string) => signature,
}));

import config from "./ponder.config";

// Ethereum mainnet makes one block every 12 seconds.
const MAINNET_SLOT_MS = 12_000;

type Network = { chainId: number; pollingInterval?: number };
const networks = (config as unknown as { networks: Record<string, Network> }).networks;

describe("how often the indexer asks its RPC for a new block", () => {
  it("every network sets its own interval, so Ponder's 1 s default never applies", () => {
    expect(Object.keys(networks).length).toBeGreaterThan(0);
    for (const [name, network] of Object.entries(networks)) {
      expect(network.pollingInterval, name).toBeTypeOf("number");
    }
  });

  it("mainnet asks at most once per block", () => {
    const mainnet = Object.values(networks).find((n) => n.chainId === 1);
    expect(mainnet, "no chainId 1 network").toBeDefined();
    expect(mainnet!.pollingInterval).toBeGreaterThanOrEqual(MAINNET_SLOT_MS);
  });
});
