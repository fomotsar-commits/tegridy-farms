// The site's own check of a Jupiter swap, loaded from the site's own source so the swap alarm
// can never hold a build to different rules than the swap page does. Between 2026-10-25 and
// 2026-12-02 this check refused every swap between two majors (the quote asked Jupiter for
// the 5 bp major-pair fee, the builder held the swap to 50): the alarm runs it on every build.
//
// Node runs the two TypeScript files as they are (type stripping, as the keeper runs
// cpswap/math.ts). Their only imports, @solana/web3.js and @solana/spl-token, are answered by
// solanaLite.mjs, so nothing is installed. If a change to the guard needs more than that, this
// fails to load, and the self-test in ci.yml says so on that change's pull request.

import { registerHooks } from 'node:module';

const SRC = new URL('../../../frontend/src/', import.meta.url).href;
const LITE = new URL('./solanaLite.mjs', import.meta.url).href;
const STANDS_IN_FOR = new Set(['@solana/web3.js', '@solana/spl-token']);

let hooked = false;
function hook() {
  if (hooked) return;
  hooked = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (!context.parentURL?.startsWith(SRC)) return nextResolve(specifier, context);
      if (STANDS_IN_FOR.has(specifier)) return { url: LITE, shortCircuit: true };
      // The site is written for a bundler, which finds `./x` at ./x.ts; Node needs the extension.
      if (/^\.\.?\//.test(specifier) && !/\.[cm]?[jt]sx?$/.test(specifier)) {
        for (const ext of ['.ts', '/index.ts']) {
          try {
            return nextResolve(`${specifier}${ext}`, context);
          } catch {
            // not there: the next form, then the specifier as written
          }
        }
      }
      return nextResolve(specifier, context);
    },
  });
}

/** What buildSwapTransaction (frontend/src/lib/jupiter.ts) does to Jupiter's answer before any wallet sees it. */
export async function loadSiteSwapCheck() {
  hook();
  const guard = await import(new URL('lib/solana/swap/jupiterTxGuard.ts', SRC).href);
  const room = await import(new URL('lib/solana/swap/walletGuardRoom.ts', SRC).href);
  return {
    /** Why the site would refuse to let a wallet sign this swap, or null when it would. */
    refusal(b64, expect) {
      return guard.jupiterTxRefusal(room.withWalletGuardRoom(b64, expect.maxPriorityLamports), expect);
    },
    JUPITER_SWAP_PROGRAM: guard.JUPITER_SWAP_PROGRAM,
  };
}
