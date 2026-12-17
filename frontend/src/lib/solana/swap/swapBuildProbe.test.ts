// @vitest-environment node
//
// THE SWAP ALARM MUST ASK WHAT THE SWAP PAGE ASKS.
//
// scripts/monitoring/swapBuildWatch.mjs quotes and builds three swaps through the production
// proxy every 30 minutes, to hear when the site can no longer build a swap that pays the venue's
// fee. It runs in plain Node, so it cannot import lib/jupiter.ts, and keeps its own copy of the
// requests (scripts/monitoring/lib/swapBuild.mjs). A copy that drifted from the site would test
// a swap nobody makes: the 5 bp / 50 bp split that refused every major pair from 2026-10-25 to
// 2026-12-02 was exactly two copies of one fee rule drifting apart. So the site's own getQuote
// and buildSwapTransaction are run here for each of the alarm's pairs, at the production fee
// settings, and every request they send, and the expectation they hold Jupiter's transaction
// to, must equal the alarm's.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PRIORITY_LEVEL,
  PROBE_USER,
  SLIPPAGE_BPS,
  SWAP_PATH,
  feeBpsFor,
  feeMintFor,
  probePairs,
  quotePath,
  readRegistry,
  siteExpectation,
  swapBody,
} from '../../../../../scripts/monitoring/lib/swapBuild.mjs';
import { SOLANA_FEE_BPS_LIVE } from '../../solanaFeeEnv';
import { LST_TOKENS } from '../../solanaTokenList';

const { held } = vi.hoisted(() => ({ held: [] as unknown[] }));
// The expectation the site holds Jupiter's transaction to, recorded; its contents have their own tests.
vi.mock('./jupiterTxGuard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./jupiterTxGuard')>()),
  jupiterTxRefusal: (_b64: string, expect: unknown) => {
    held.push(expect);
    return null;
  },
}));

const reg = readRegistry(JSON.parse(readFileSync(new URL('../../../../scripts/addresses.json', import.meta.url), 'utf8')));

/** lib/jupiter.ts as production builds it: the fee owner is the vault, at the live rate (solanaFeeGuardPlugin.ts). */
async function productionSite() {
  vi.resetModules();
  vi.stubEnv('VITE_SOLANA_FEE_ACCOUNT', reg.vault);
  vi.stubEnv('VITE_SOLANA_PLATFORM_FEE_BPS', String(SOLANA_FEE_BPS_LIVE));
  const sent = vi.fn(async (url: string) => new Response(JSON.stringify(url.includes('/quote?') ? {} : { swapTransaction: 'AAAA' }), { status: 200 }));
  vi.stubGlobal('fetch', sent);
  return { jupiter: await import('../../jupiter'), sent };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  held.length = 0;
});

describe('the swap alarm asks exactly what the swap page asks', () => {
  for (const pair of probePairs(reg)) {
    it(`${pair.label}: the same quote request, the same build, held to the same check`, async () => {
      const { jupiter, sent } = await productionSite();
      await jupiter.getQuote({ inputMint: pair.inputMint, outputMint: pair.outputMint, amount: pair.amount, slippageBps: SLIPPAGE_BPS });
      expect(sent.mock.calls[0]![0]).toBe(quotePath(pair, pair.amount));

      const quote = {
        inputMint: pair.inputMint, outputMint: pair.outputMint, inAmount: pair.amount, outAmount: '1', otherAmountThreshold: '1',
        swapMode: 'ExactIn', slippageBps: SLIPPAGE_BPS, priceImpactPct: '0', routePlan: [], platformFee: { amount: '1', feeBps: pair.feeBps },
      };
      await jupiter.buildSwapTransaction({ quote, userPublicKey: PROBE_USER, priorityLevel: PRIORITY_LEVEL });
      const [url, init] = sent.mock.calls[1] as unknown as [string, RequestInit];
      expect(url).toBe(SWAP_PATH);
      expect(JSON.parse(String(init.body))).toEqual(swapBody(quote, pair));
      expect(held).toEqual([siteExpectation(quote, pair)]);
    });
  }

  it("the alarm's fee rule is the site's for every pair of its coins, the staked-SOL majors and BAYLA", async () => {
    const { jupiter } = await productionSite();
    const coins = [...new Set([reg.bayla, ...LST_TOKENS.map((t) => t.mint), ...probePairs(reg).flatMap((p) => [p.inputMint, p.outputMint]), 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'])];
    for (const a of coins) {
      for (const b of coins) {
        if (a === b) continue;
        expect(feeBpsFor(a, b), `${a} -> ${b}`).toBe(jupiter.platformFeeBpsFor(a, b));
        expect(feeMintFor(a, b), `${a} -> ${b}`).toBe(jupiter.pickFeeMint(a, b, 'ExactIn'));
      }
    }
  });
});
