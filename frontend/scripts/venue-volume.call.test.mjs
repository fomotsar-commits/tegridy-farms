// THE CALL and the all-time volume counter (scripts/lib/venue-volume-chain.mjs jupiterSwap), checked, not assumed.
//
// The counter finds a Jupiter swap by the venue's fee reaching its account, and counts it from Jupiter's own events:
// each hop's amounts, with a fee taken from the input added back. On a called buy the fee is 50 points less the
// caller's cut, and the cut goes to the caller beside the swap. Built from the V2 test run the counter is already
// pinned on (0.097 SOL to BAYLA), made a Resident's called buy: 0.000097 SOL to the caller, 0.096903 SOL swapped at
// 40 points. What it counts: the swap in full, its fee included. What it does not: the cut, paid beside it.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { base58 } from "@scure/base";
import { jupiterSwap, SOL_MINT } from "./lib/venue-volume-chain.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const V2 = JSON.parse(readFileSync(join(HERE, "fixtures", "venue-volume", "v2-simulation.json"), "utf-8"));
const WSOL_FEE = "2sa31zceMSTAAbSu5wfSnNA6sBYzS7r97nvZYaQouEXa";
const SWAPS_EVENT = "e445a52e51cb9a1d982f4eebc0606e6a";

/** The test run with its first hop's input and the fee account's gain set: the same swap at another fee. */
function atFee(tx, hopIn, fee) {
  const t = structuredClone(tx);
  let found = 0;
  for (const group of t.meta.innerInstructions)
    for (const ix of group.instructions) {
      if (ix.programId !== "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4" || typeof ix.data !== "string") continue;
      const d = Buffer.from(base58.decode(ix.data));
      if (d.subarray(0, 16).toString("hex") !== SWAPS_EVENT) continue;
      d.writeBigUInt64LE(hopIn, 20 + 32);
      ix.data = base58.encode(Uint8Array.from(d));
      found++;
    }
  expect(found).toBe(1);
  const pre = BigInt(t.meta.preTokenBalances[0].uiTokenAmount.amount);
  t.meta.postTokenBalances[0].uiTokenAmount.amount = String(pre + fee);
  return t;
}

describe("a called buy in the volume counter", () => {
  const T = 97_000_000n; // what the buyer paid
  const cut = (T * 10n) / 10_000n; // a Resident's 10 points, to the caller
  const swapped = T - cut;
  const fee40 = (swapped * 40n) / 10_000n;

  it("the test run as it is (no call): the whole 0.097 SOL", () => {
    const fee50 = (T * 50n) / 10_000n;
    expect(jupiterSwap(atFee(V2.v2SolToBaylaFeeIn, T - fee50, fee50), WSOL_FEE).leg).toEqual({ mint: SOL_MINT, raw: T });
  });

  it("the lower fee does not shrink it: the swap counts in full, its 40 points included", () => {
    expect(jupiterSwap(atFee(V2.v2SolToBaylaFeeIn, swapped - fee40, fee40), WSOL_FEE).leg).toEqual({ mint: SOL_MINT, raw: swapped });
  });

  it("the caller's cut, paid beside the swap, is not volume: 0.1% of this buy (at most 0.2%, an Elder's)", () => {
    const counted = jupiterSwap(atFee(V2.v2SolToBaylaFeeIn, swapped - fee40, fee40), WSOL_FEE).leg.raw;
    expect(T - counted).toBe(cut);
    expect((T - counted) * 1000n).toBe(T);
  });
});
