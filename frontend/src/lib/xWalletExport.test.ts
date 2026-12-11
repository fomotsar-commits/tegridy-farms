import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { privyAppId, privyConfig, withoutPrivyWalletReturn, xWalletAddress, type LinkedAccountLike } from './xWalletExport';

const solana = (over: Partial<LinkedAccountLike>): LinkedAccountLike => ({
  type: 'wallet',
  chainType: 'solana',
  walletClientType: 'privy',
  connectorType: 'embedded',
  walletIndex: 0,
  ...over,
});

describe('xWalletAddress: the wallet the X sign-in uses', () => {
  it('is the enclave wallet, whatever its index', () => {
    const accounts = [
      solana({ address: 'OLDKind1111111111111111111111111111111111', walletIndex: 0 }),
      solana({ address: 'ENCLAVE1111111111111111111111111111111111', walletIndex: 1, id: 'w1', recoveryMethod: 'privy-v2' }),
    ];
    expect(xWalletAddress(accounts)).toBe('ENCLAVE1111111111111111111111111111111111');
  });

  it('takes the lowest index among enclave wallets', () => {
    const accounts = [
      solana({ address: 'SECOND11111111111111111111111111111111111', walletIndex: 2, id: 'w2', recoveryMethod: 'privy-v2' }),
      solana({ address: 'FIRST111111111111111111111111111111111111', walletIndex: 1, id: 'w1', recoveryMethod: 'privy-v2' }),
    ];
    expect(xWalletAddress(accounts)).toBe('FIRST111111111111111111111111111111111111');
  });

  it('falls back to index 0 when no wallet is of the enclave kind, as Privy does', () => {
    const accounts = [
      solana({ address: 'INDEX1111111111111111111111111111111111111', walletIndex: 1 }),
      solana({ address: 'INDEX0111111111111111111111111111111111111', walletIndex: 0 }),
    ];
    expect(xWalletAddress(accounts)).toBe('INDEX0111111111111111111111111111111111111');
  });

  it('never picks an Ethereum wallet, a wallet another app connected, or a non-wallet account', () => {
    const accounts: LinkedAccountLike[] = [
      { type: 'twitter_oauth' },
      solana({ address: '0xEthereum', chainType: 'ethereum', id: 'e', recoveryMethod: 'privy-v2' }),
      solana({ address: 'PHANTOM1111111111111111111111111111111111', walletClientType: 'phantom', connectorType: 'solana_adapter', id: 'p', recoveryMethod: 'privy-v2' }),
      // Each of Privy's two marks on its own: neither alone makes a wallet the X one.
      solana({ address: 'OTHERCLIENT11111111111111111111111111111', walletClientType: 'solflare', id: 'c', recoveryMethod: 'privy-v2' }),
      solana({ address: 'OTHERCONNECTOR1111111111111111111111111111', connectorType: 'solana_adapter', id: 'k', recoveryMethod: 'privy-v2' }),
    ];
    expect(xWalletAddress(accounts)).toBeNull();
  });

  it('is null for no user', () => {
    expect(xWalletAddress(undefined)).toBeNull();
    expect(xWalletAddress([])).toBeNull();
  });
});

describe('privyAppId', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is the trimmed App ID', () => {
    vi.stubEnv('VITE_PRIVY_APP_ID', '  clabc123def456ghi789jkl0m  ');
    expect(privyAppId()).toBe('clabc123def456ghi789jkl0m');
  });

  it('is empty when unset, not an ID, or not the 25 characters Privy takes', () => {
    for (const raw of ['', 'short', 'cl abc 123 def 456 ghi 78', 'clabc123def456ghi789jkl0', 'clabc123def456ghi789jkl0mn']) {
      vi.stubEnv('VITE_PRIVY_APP_ID', raw);
      expect(privyAppId(), `${raw.length} characters: ${raw}`).toBe('');
    }
  });
});

describe('privyConfig: where X sends the visitor back', () => {
  it('is exactly https://memetics.finance/x-wallet on the site, the one line in Privy’s list', () => {
    expect(privyConfig('https://memetics.finance').customOAuthRedirectUrl).toBe('https://memetics.finance/x-wallet');
  });

  it('keeps sign-in to X only, makes no wallet and moves none', () => {
    const config = privyConfig('https://memetics.finance');
    expect(config.loginMethods).toEqual(['twitter']);
    expect(config.embeddedWallets?.solana?.createOnLogin).toBe('off');
    expect(config.embeddedWallets?.ethereum?.createOnLogin).toBe('off');
    expect(config.embeddedWallets?.disableAutomaticMigration).toBe(true);
  });
});

describe("withoutPrivyWalletReturn: a link can't open Privy's wallet sheets", () => {
  it("drops Privy's three wallet-return words and keeps the rest of the address", () => {
    expect(
      withoutPrivyWalletReturn('https://memetics.finance/x-wallet?privy_connector=solana_adapter&privy_wallet_client=phantom&privy_connect_only=true&ref=tweet#how'),
    ).toBe('https://memetics.finance/x-wallet?ref=tweet#how');
  });

  it.each(['privy_connector=solana_adapter', 'privy_wallet_client=phantom', 'privy_connect_only=true'])('drops %s alone', (word) => {
    expect(withoutPrivyWalletReturn(`https://memetics.finance/x-wallet?${word}`)).toBe('https://memetics.finance/x-wallet');
  });

  it("leaves X's own way back to Privy, and a clean address, as they are", () => {
    expect(withoutPrivyWalletReturn('https://memetics.finance/x-wallet?privy_oauth_code=a&privy_oauth_state=b&privy_oauth_provider=twitter')).toBeNull();
    expect(withoutPrivyWalletReturn('https://memetics.finance/x-wallet?ref=tweet')).toBeNull();
    expect(withoutPrivyWalletReturn('https://memetics.finance/x-wallet')).toBeNull();
  });
});

// A package Privy's build imports by name but this site lacks is an "optional peer": Vite swaps
// in an empty module, and the build FAILS (MISSING_EXPORT) the day VITE_PRIVY_APP_ID is set,
// never in CI, whose builds have none. So every package the page's two imports reach by a
// static import must be installed. A dynamic import() may be absent only if Privy catches it.
describe("Privy's React SDK: everything /x-wallet's imports reach is installed", () => {
  const require = createRequire(import.meta.url);
  const esm = join(dirname(require.resolve('@privy-io/react-auth')), '..', 'esm');
  const pkgRoot = join(esm, '..', '..');
  const NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(?:\/[\w./-]*)?$/i;
  const packageOf = (spec: string) => spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/');
  const installed = (pkg: string) =>
    existsSync(join(pkgRoot, 'node_modules', pkg, 'package.json'))
    || existsSync(join(pkgRoot, '..', '..', pkg, 'package.json'));

  // The closure of the two entries this site imports, chunk by chunk, as Rollup output reads.
  const seen = new Set<string>();
  const statics = new Set<string>();
  const dynamics = new Set<string>();
  const queue = ['index.mjs', 'solana.mjs'];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const src = readFileSync(join(esm, file), 'utf8');
    const found = [
      ...[...src.matchAll(/(?:^|[;}{)\s])(?:import|export)\s*(?:[^"'()]*?from\s*)?["']([^"'\s]+)["']/g)].map((m) => [m[1], statics] as const),
      ...[...src.matchAll(/import\(\s*["']([^"'\s]+)["']\s*\)/g)].map((m) => [m[1], dynamics] as const),
    ];
    for (const [spec, into] of found) {
      if (spec.startsWith('./')) queue.push(spec.slice(2));
      else if (NAME.test(spec)) into.add(packageOf(spec));
    }
  }

  it('walks a real closure', () => {
    expect(seen.size, 'the walk found almost no chunks: the import pattern drifted').toBeGreaterThan(20);
    expect([...statics]).toContain('@solana-program/memo');
  });

  it('every package it imports statically is installed', () => {
    const missing = [...statics].filter((pkg) => !installed(pkg)).sort();
    expect(missing, 'imported by Privy, not installed: install each, at a version its peer range accepts').toEqual([]);
  });

  it("the only one it may import while absent is Farcaster's, which Privy loads in a try/catch inside a Farcaster app", () => {
    expect([...dynamics].filter((pkg) => !statics.has(pkg) && !installed(pkg)).sort()).toEqual(['@farcaster/mini-app-solana']);
  });

  // One step further: a package Privy reaches imports ITS peers, which npm does not install
  // for it (@stripe/crypto imports @stripe/stripe-js). Vite resolves from where it is.
  it('every package it reaches has its required peers installed', () => {
    const dirOf = (pkg: string, from: string): string | null => {
      for (let dir = from; ; dir = dirname(dir)) {
        const at = join(dir, 'node_modules', pkg);
        if (existsSync(join(at, 'package.json'))) return at;
        if (dirname(dir) === dir) return null;
      }
    };
    const missing: string[] = [];
    for (const pkg of new Set([...statics, ...dynamics])) {
      const at = dirOf(pkg, pkgRoot);
      if (!at) continue;
      const manifest = JSON.parse(readFileSync(join(at, 'package.json'), 'utf8')) as {
        peerDependencies?: Record<string, string>;
        peerDependenciesMeta?: Record<string, { optional?: boolean }>;
      };
      for (const peer of Object.keys(manifest.peerDependencies ?? {})) {
        if (manifest.peerDependenciesMeta?.[peer]?.optional) continue;
        if (!dirOf(peer, at)) missing.push(`${pkg} needs ${peer}`);
      }
    }
    expect(missing.sort(), 'a peer of a package Privy reaches, not installed').toEqual([]);
  });
});
