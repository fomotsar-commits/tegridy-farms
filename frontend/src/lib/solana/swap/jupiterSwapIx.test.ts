// @vitest-environment node
// (Under jsdom a Uint8Array from the other realm fails web3.js's address checks.)
import { describe, expect, it } from 'vitest';
import { VersionedTransaction } from '@solana/web3.js';
import { JUPITER_SWAP_PROGRAM, jupiterSwapIxRefusal, type JupiterSwapIxExpectation } from './jupiterTxGuard';
import {
  LIVE_USER, SWAP_SHARED_SOL_BAYLA, SWAP_SHARED_USDC_SOL, SWAP_SOL_BAYLA, SWAP_SOL_USDC, SWAP_USDC_SOL,
} from './__fixtures__/jupiterLive';

// The aggregator's part of a split is ONE Jupiter instruction inside a transaction the site
// builds itself. Each case starts from the swap instruction of a REAL Jupiter answer and
// changes one thing. Accounts the capture loaded from a lookup table stand in as `alt:n`:
// no rule reads them.

type Fx = typeof SWAP_SOL_USDC;
const FIXTURES = { SWAP_SOL_USDC, SWAP_USDC_SOL, SWAP_SOL_BAYLA, SWAP_SHARED_USDC_SOL, SWAP_SHARED_SOL_BAYLA };
const STRANGER = '11111111111111111111111111111111';

function swapIxOf(fx: Fx): { keys: string[]; data: Uint8Array } {
  const m = VersionedTransaction.deserialize(Buffer.from(fx.tx, 'base64')).message;
  const keys = m.staticAccountKeys.map((k) => k.toBase58());
  const ix = m.compiledInstructions.find((i) => keys[i.programIdIndex] === JUPITER_SWAP_PROGRAM)!;
  return { keys: ix.accountKeyIndexes.map((i) => keys[i] ?? `alt:${i}`), data: Uint8Array.from(ix.data) };
}
const expectOf = (fx: Fx, over: Partial<JupiterSwapIxExpectation> = {}): JupiterSwapIxExpectation =>
  ({ kind: 'swap', user: LIVE_USER, quote: fx.quote, feeBps: 50, feeAccount: fx.feeAccount, ...over });
const isShared = (fx: Fx) => fx === SWAP_SHARED_USDC_SOL || fx === SWAP_SHARED_SOL_BAYLA;

describe('one Jupiter swap instruction, as the split carries it', () => {
  for (const [name, fx] of Object.entries(FIXTURES)) {
    it(`${name}: the real instruction passes`, () => {
      const { keys, data } = swapIxOf(fx);
      expect(jupiterSwapIxRefusal(keys, data, expectOf(fx))).toBeNull();
    });

    it(`${name}: spending from an account other than the trader's for the coin paid in is refused`, () => {
      const { keys, data } = swapIxOf(fx);
      const slot = isShared(fx) ? 2 : 1;
      // The trader's OWN account, for the other coin: still not the one the split funds.
      const destination = keys[isShared(fx) ? 5 : 2]!;
      expect(jupiterSwapIxRefusal(keys.with(slot, destination), data, expectOf(fx))).toMatch(/spends from an account that is not yours/);
      expect(jupiterSwapIxRefusal(keys.with(slot, STRANGER), data, expectOf(fx))).toMatch(/spends from an account that is not yours/);
    });
  }

  it('paying into a stranger is refused', () => {
    const { keys, data } = swapIxOf(SWAP_SOL_USDC);
    expect(jupiterSwapIxRefusal(keys.with(2, STRANGER), data, expectOf(SWAP_SOL_USDC))).toMatch(/pays into an account that is not yours/);
  });

  it('a different amount sold than the leg was quoted for is refused', () => {
    const { keys, data } = swapIxOf(SWAP_SOL_USDC);
    const quote = { ...SWAP_SOL_USDC.quote, inAmount: '49999999' };
    expect(jupiterSwapIxRefusal(keys, data, expectOf(SWAP_SOL_USDC, { quote }))).toMatch(/sells a different amount/);
  });

  it("the venue's fee paid to another account is refused", () => {
    const { keys, data } = swapIxOf(SWAP_SHARED_USDC_SOL);
    expect(jupiterSwapIxRefusal(keys.with(12, STRANGER), data, expectOf(SWAP_SHARED_USDC_SOL))).toMatch(/fee to another account/);
  });

  it('an instruction too short to read is refused, never passed', () => {
    const { keys, data } = swapIxOf(SWAP_SOL_USDC);
    expect(jupiterSwapIxRefusal(keys, data.subarray(0, 12), expectOf(SWAP_SOL_USDC))).not.toBeNull();
    expect(jupiterSwapIxRefusal([], data, expectOf(SWAP_SOL_USDC))).not.toBeNull();
  });
});
