// A JSON-RPC stand-in for the vault-queue tests: it serves the mainnet accounts captured on
// 2026-12-07 (mainnet-2026-12-07.json), honouring getMultipleAccounts' dataSlice and
// minContextSlot, and records each call. `override` replaces an account by address (null deletes
// it; `rpcData` replaces the data tuple the node answers); `fail` answers 503 everywhere.
// Per upstream URL: `hang` never answers (the try times out), `garble` answers a 200 that is not
// JSON, and `lag` is a node behind the others: for a call that asks for any of `lag.hide`, it
// answers from an older slot where those accounts do not exist yet. `onCall` runs first on each call.
// `mangle: { url, fn }` lets that upstream answer a 200 the read did not ask for: `fn(result, call)`
// gets the right answer (`call` = { keys, minContextSlot }) and returns what the node sends instead.
// `slotOf({ keys })` sets the slot a call is answered at (FX.slot when it says nothing): a read
// that asks for a later slot than that is told the node is behind. The chain's clock (the Clock
// sysvar) reads FX_CLOCK_MS, the time the tests read at; `clockMs` sets another.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

export const FX = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "mainnet-2026-12-07.json"), "utf-8"));

/** The Clock sysvar and its 40 bytes: slot, epoch start, epoch, leader epoch, then unix_timestamp at 32. */
export const CLOCK = "SysvarC1ock11111111111111111111111111111111";
export const FX_CLOCK_MS = Date.parse("2026-12-07T21:00:00Z");
export function clockAccount(ms, slot = FX.slot) {
  const b = Buffer.alloc(40);
  b.writeBigUInt64LE(BigInt(slot), 0);
  b.writeBigInt64LE(BigInt(Math.floor(ms / 1000)), 32);
  return { owner: "Sysvar1111111111111111111111111111111111111", executable: false, lamports: 1169280, space: 40, data: b.toString("base64") };
}

const rpcError = (code, message) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code, message } }), { status: 200 });

export function chain({ override = {}, fail = false, fn = (impl) => impl, hang = null, garble = null, lag = null, onCall = null, mangle = null, slotOf = null, clockMs = FX_CLOCK_MS } = {}) {
  const accounts = new Map();
  const put = (address, v) => v && accounts.set(address, v);
  put(FX.multisig.address, FX.multisig);
  for (const k of Object.keys(FX.proposals)) put(FX.proposals[k].address, FX.proposals[k]);
  for (const k of Object.keys(FX.transactions)) put(FX.transactions[k].address, FX.transactions[k]);
  for (const [address, p] of Object.entries(FX.programs)) {
    put(address, p.program);
    put(p.programData.address, p.programData);
  }
  // The clock answers from the slot the node answers at, as the chain's own does (an override stands as given).
  const ownClock = clockAccount(clockMs);
  put(CLOCK, ownClock);
  for (const [k, v] of Object.entries(override)) (v === null ? accounts.delete(k) : accounts.set(k, v));
  const calls = [];
  const fetchImpl = fn(async (url, init) => {
    const { method, params } = JSON.parse(init.body);
    const keys = params[0] ?? [];
    calls.push({ url, method, n: keys.length, slice: params[1]?.dataSlice, minContextSlot: params[1]?.minContextSlot, keys });
    if (onCall) await onCall({ url, keys });
    if (fail) return new Response("upstream down", { status: 503 });
    if (hang && url === hang) throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    if (garble && url === garble) return new Response("<html>bad gateway</html>", { status: 200 });
    if (method !== "getMultipleAccounts") throw new Error(`unexpected ${method}`);
    const behind = lag && url === lag.url && keys.some((k) => lag.hide.includes(k));
    const slot = behind ? FX.slot - 50 : (slotOf?.({ keys }) ?? FX.slot);
    const min = params[1]?.minContextSlot;
    if (min !== undefined && slot < min) return rpcError(-32016, "Minimum context slot has not been reached");
    const slice = params[1]?.dataSlice;
    const value = keys.map((a) => {
      const v = accounts.get(a) === ownClock ? clockAccount(clockMs, slot) : accounts.get(a);
      if (!v || (behind && lag.hide.includes(a))) return null;
      const meta = { owner: v.owner, executable: v.executable, lamports: v.lamports, space: v.space };
      if (v.rpcData !== undefined) return { ...meta, data: v.rpcData };
      let data = Buffer.from(v.data, "base64");
      if (slice) data = data.subarray(slice.offset, slice.offset + slice.length);
      return { ...meta, data: [data.toString("base64"), "base64"] };
    });
    let result = { context: { slot }, value };
    if (mangle && url === mangle.url) result = mangle.fn(structuredClone(result), { keys, minContextSlot: min });
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
  });
  return { fetchImpl, calls };
}
