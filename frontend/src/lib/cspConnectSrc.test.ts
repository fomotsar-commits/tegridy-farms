// The MetaMask row (RainbowKit → wagmi metaMask() → @metamask/connect-evm) reaches hosts
// no other wallet does. On a phone it pairs with the MetaMask app over a relay websocket;
// once connected it sends the wallet's reads (eth_call, eth_estimateGas, receipts) to each
// chain's rpcUrls.default, never to our transports. A host the CSP omits kills the flow
// in production only. Hosts are read from the shipped SDK build, so a bump that moves
// one fails here.

import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { cspAllows } from '../test/csp';
import { WAGMI_CHAINS } from './chains/viemChains';

const require = createRequire(import.meta.url);

type Exports = { '.': { browser?: { import?: string }; import?: { default?: string } } };

/** The build a browser bundle takes from `pkg`, found through the package's own exports map. */
const shippedBuild = (pkg: string): string => {
  const manifest = require.resolve(`${pkg}/package.json`);
  const entry = (JSON.parse(readFileSync(manifest, 'utf-8')) as { exports: Exports }).exports['.'];
  const file = entry.browser?.import ?? entry.import?.default;
  expect(file, `${pkg} exports no browser/import build`).toBeTruthy();
  return readFileSync(join(dirname(manifest), file!), 'utf-8');
};

const urlLiterals = (source: string, scheme: string): string[] =>
  [...new Set(source.match(new RegExp(`${scheme}://[^"'\`\\s]+`, 'g')) ?? [])];

describe('vercel.json CSP connect-src: the MetaMask connector', () => {
  it('permits every websocket the MetaMask SDK can open (the mobile pairing relay)', () => {
    const sockets = urlLiterals(shippedBuild('@metamask/connect-multichain'), 'wss');
    expect(sockets.length, 'no wss:// URL found in the SDK build: find where it pairs now').toBeGreaterThan(0);
    for (const url of sockets) {
      expect(cspAllows('connect-src', url), `connect-src blocks ${url}: tapping MetaMask on a `
        + 'phone opens the app, and the page never hears it answer').toBe(true);
    }
  });

  it.each(WAGMI_CHAINS.map((chain) => [chain.name, chain] as const))(
    'permits the %s rpcUrls.default the SDK sends reads to',
    (_name, chain) => {
      expect(chain.rpcUrls.default.http.length).toBeGreaterThan(0);
      for (const url of chain.rpcUrls.default.http) {
        expect(cspAllows('connect-src', url), `connect-src blocks ${url}: with MetaMask connected, `
          + `every gas estimate and receipt read on ${chain.name} fails`).toBe(true);
      }
    },
  );

  // RainbowKit passes enableAnalytics:false, which connect-evm v2 ignores (it reads
  // analytics.enabled, and wagmi overwrites `analytics`). The CSP is what keeps it off.
  it('keeps MetaMask analytics blocked', () => {
    const endpoints = urlLiterals(shippedBuild('@metamask/analytics'), 'https')
      .filter((url) => /analytics/.test(new URL(url).hostname));
    expect(endpoints.length, 'no analytics endpoint found in @metamask/analytics').toBeGreaterThan(0);
    for (const url of endpoints) expect(cspAllows('connect-src', url), `connect-src permits ${url}`).toBe(false);
  });
});

// /x-wallet's key export (components/xwallet/XWalletPrivy.tsx, Privy's React SDK). Privy's
// window shows the key in a frame from the SDK's API host, which the page also fetches.
// Blocked, "Show my key" opens an empty window, in production only. Hosts are read from
// every file of the installed SDK's own build. Not its *.rpc.privy.systems: Solana reads
// for screens this page never opens (funding, sending).
describe("vercel.json CSP: Privy's key export on /x-wallet", () => {
  const esm = (() => {
    let dir = dirname(require.resolve('@privy-io/react-auth'));
    while (!existsSync(join(dir, 'package.json'))
      || (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8')) as { name?: string }).name !== '@privy-io/react-auth') {
      expect(dirname(dir), 'no package.json for @privy-io/react-auth').not.toBe(dir);
      dir = dirname(dir);
    }
    const out = join(dir, 'dist', 'esm');
    return readdirSync(out).filter((f) => f.endsWith('.mjs')).map((f) => readFileSync(join(out, f), 'utf-8'));
  })();

  it("builds the export window's frame on the API host", () => {
    expect(esm.some((src) => src.includes('/embedded-wallets/export')), "no export frame path in the SDK's build: find where it shows the key now").toBe(true);
  });

  it('permits every privy.io host its build names, but the docs and the home page, in connect-src and frame-src', () => {
    const hosts = new Set(
      esm.flatMap((src) => urlLiterals(src, 'https'))
        .map((url) => url.replace(/\$\{[^}]*\}/g, 'x'))
        // A bare "https://" in the build is not a host.
        .flatMap((url) => (URL.canParse(url) ? [new URL(url).hostname] : []))
        .filter((host) => host.endsWith('.privy.io') && host !== 'docs.privy.io'),
    );
    expect([...hosts], 'the API host the SDK defaults to').toContain('auth.privy.io');
    for (const host of hosts) {
      expect(cspAllows('connect-src', `https://${host}/api/v1/apps/app`), `connect-src blocks ${host}`).toBe(true);
      expect(cspAllows('frame-src', `https://${host}/apps/app/embedded-wallets/export`), `frame-src blocks ${host}: no key shown`).toBe(true);
    }
  });
});

// Phantom's Google or Apple sign-in (lib/solanaPhantomConnect.ts). The page itself LEAVES
// for connect.phantom.app (a navigation, which connect-src does not govern), and after the
// return it fetches the token exchange and the wallet service: blocked, the visitor comes
// back from Google to a page that cannot finish signing in, in production only. Hosts are
// read from the installed SDK's own builds, so a bump that moves one fails here.
describe("vercel.json CSP connect-src: Phantom's Google or Apple sign-in", () => {
  // These packages export no ./package.json: find each one's folder from its entry.
  const packageDir = (from: NodeJS.Require, pkg: string): string => {
    const named = (dir: string) =>
      existsSync(join(dir, 'package.json'))
      && (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8')) as { name?: string }).name === pkg;
    let dir = dirname(from.resolve(pkg));
    while (!named(dir)) {
      const up = dirname(dir);
      expect(up, `no package.json for ${pkg}`).not.toBe(dir);
      dir = up;
    }
    return dir;
  };
  const sdkRequire = createRequire(join(packageDir(require, '@phantom/browser-sdk'), 'package.json'));
  const phantomBuild = (pkg: string): string => {
    const dir = pkg === '@phantom/browser-sdk' ? packageDir(require, pkg) : packageDir(sdkRequire, pkg);
    const { exports } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8')) as { exports: { '.': { import: string } } };
    return readFileSync(join(dir, exports['.'].import), 'utf-8');
  };
  // Pages the visitor is SENT to, never fetched: the sign-in page, and Phantom's app link.
  const NAVIGATED_TO = new Set(['connect.phantom.app', 'phantom.app']);

  it('permits the token exchange and the wallet service the SDK defaults to', () => {
    const constants = phantomBuild('@phantom/constants');
    const auth = constants.match(/DEFAULT_AUTH_API_BASE_URL = "([^"]+)"/)?.[1];
    const wallets = constants.match(/DEFAULT_WALLET_API_URL = "([^"]+)"/)?.[1];
    expect(auth, 'no DEFAULT_AUTH_API_BASE_URL in @phantom/constants: find where it signs in now').toBeTruthy();
    expect(wallets, 'no DEFAULT_WALLET_API_URL in @phantom/constants').toBeTruthy();
    for (const url of [new URL('/oauth2/token', auth!).toString(), `${wallets}/kms/rpc`]) {
      expect(cspAllows('connect-src', url), `connect-src blocks ${url}: Google or Apple sign-in cannot finish`).toBe(true);
    }
  });

  it('permits every other phantom.app host its builds name', () => {
    const hosts = new Set<string>();
    for (const pkg of ['@phantom/browser-sdk', '@phantom/constants', '@phantom/auth2', '@phantom/client', '@phantom/embedded-provider-core']) {
      for (const url of urlLiterals(phantomBuild(pkg), 'https')) {
        const host = new URL(url.replace(/\$\{[^}]*\}/g, 'x')).hostname;
        if (host.endsWith('phantom.app') && !NAVIGATED_TO.has(host)) hosts.add(host);
      }
    }
    expect(hosts.size, 'no phantom.app host found in the SDK builds').toBeGreaterThan(0);
    for (const host of hosts) expect(cspAllows('connect-src', `https://${host}/`), `connect-src blocks ${host}`).toBe(true);
  });
});

// Privy's X sign-in (lib/solanaPrivyConnect.ts). The page LEAVES for X's sign-in (a
// navigation), then talks to Privy's API and runs Privy's hidden key frame, both on the
// SDK's base URL. Blocked, the visitor comes back from X to a page that cannot sign in, in
// production only. The host is read from the installed SDK's own build.
describe("vercel.json CSP: Privy's X sign-in", () => {
  // The package exports no ./package.json: walk up from its entry to its own.
  const coreBuild = (): string => {
    let dir = dirname(require.resolve('@privy-io/js-sdk-core'));
    while (!existsSync(join(dir, 'package.json'))) {
      expect(dirname(dir), 'no package.json for @privy-io/js-sdk-core').not.toBe(dir);
      dir = dirname(dir);
    }
    const { name, module } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8')) as { name: string; module: string };
    expect(name).toBe('@privy-io/js-sdk-core');
    return readFileSync(join(dir, module), 'utf-8');
  };

  it('permits the API and the key frame on the base URL the SDK defaults to', () => {
    const base = coreBuild().match(/baseUrl\s*=\s*\w+\.baseUrl\s*\?\?\s*[`'"]([^`'"]+)[`'"]/)?.[1];
    expect(base, 'no default baseUrl in @privy-io/js-sdk-core: find where it signs in now').toBeTruthy();
    expect(cspAllows('connect-src', `${base}/api/v1/oauth/init`), `connect-src blocks ${base}: X sign-in cannot start`).toBe(true);
    expect(cspAllows('frame-src', `${base}/apps/app/embedded-wallets`), `frame-src blocks ${base}: no wallet, no signature`).toBe(true);
  });

  it('permits every privy.io host its build names, but the docs', () => {
    const hosts = new Set(
      urlLiterals(coreBuild(), 'https')
        .map((url) => new URL(url.replace(/\$\{[^}]*\}/g, 'x')).hostname)
        // privy.io itself appears only inside sign-in message text; docs.privy.io only in error text.
        .filter((host) => host.endsWith('.privy.io') && host !== 'docs.privy.io'),
    );
    expect(hosts.size, 'no privy.io host found in the SDK build').toBeGreaterThan(0);
    for (const host of hosts) expect(cspAllows('connect-src', `https://${host}/`), `connect-src blocks ${host}`).toBe(true);
  });
});
