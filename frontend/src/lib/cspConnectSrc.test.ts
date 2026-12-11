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
