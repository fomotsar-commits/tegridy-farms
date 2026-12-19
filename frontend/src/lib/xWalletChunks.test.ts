// @vitest-environment node
//
// Privy's React SDK loads with /x-wallet only. vite.config.ts names chunks every page loads
// (vendor-viem, vendor-crypto, ...) by package path, so Privy's own viem copies and the Tempo
// chain code it alone uses joined them: on a production-shaped build (2026-12-08) the entry's
// static closure grew from 920 KB to 1,120 KB gzipped once VITE_PRIVY_APP_ID was set.
import { describe, expect, it } from 'vitest';
import type { ConfigEnv, UserConfig } from 'vite';
import viteConfig from '../../vite.config';

const config = (viteConfig as (env: ConfigEnv) => UserConfig)({ command: 'build', mode: 'production', isSsrBuild: false, isPreview: false });
const manualChunks = (config.build?.rollupOptions?.output as { manualChunks: (id: string) => string | null | undefined }).manualChunks;
const NM = 'C:/site/frontend/node_modules';

describe('vite.config.ts manualChunks: Privy’s dependencies stay out of the chunks every page loads', () => {
  it.each([
    ['Privy’s own viem copy', `${NM}/@privy-io/react-auth/node_modules/viem/_esm/index.js`],
    ['a viem copy under another Privy package', `${NM}/@privy-io/are-addresses-equal/node_modules/viem/_esm/utils/address/isAddressEqual.js`],
    ['Privy’s own @noble copy', `${NM}/@privy-io/react-auth/node_modules/@walletconnect/utils/node_modules/@noble/curves/esm/secp256k1.js`],
    ['viem’s Tempo code', `${NM}/viem/_esm/tempo/Abis.js`],
    ['viem’s Tempo chains', `${NM}/viem/_esm/chains/definitions/tempoModerato.js`],
  ])('%s is left to Privy’s lazy chunks', (_what, id) => {
    expect(manualChunks(id)).toBeUndefined();
  });

  it.each([
    [`${NM}/viem/_esm/index.js`, 'vendor-viem'],
    [`${NM}/viem/_esm/chains/definitions/mainnet.js`, 'vendor-viem'],
    [`${NM}/viem/_esm/utils/transaction/parseTransaction.js`, 'vendor-viem'],
    [`${NM}/@noble/curves/esm/secp256k1.js`, 'vendor-crypto'],
    [`${NM}/wagmi/dist/esm/exports/index.js`, 'vendor-wagmi'],
  ])('the site’s own %s keeps %s', (id, chunk) => {
    expect(manualChunks(id)).toBe(chunk);
  });
});
