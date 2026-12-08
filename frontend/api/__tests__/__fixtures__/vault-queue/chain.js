// A JSON-RPC stand-in for the vault-queue tests: it serves the mainnet accounts captured on
// 2026-12-07 (mainnet-2026-12-07.json), honouring getMultipleAccounts' dataSlice, and records
// each call. `override` replaces an account by address (null deletes it); `fail` answers 503.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

export const FX = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "mainnet-2026-12-07.json"), "utf-8"));

export function chain({ override = {}, fail = false, fn = (impl) => impl } = {}) {
  const accounts = new Map();
  const put = (address, v) => v && accounts.set(address, v);
  put(FX.multisig.address, FX.multisig);
  for (const k of Object.keys(FX.proposals)) put(FX.proposals[k].address, FX.proposals[k]);
  for (const k of Object.keys(FX.transactions)) put(FX.transactions[k].address, FX.transactions[k]);
  for (const [address, p] of Object.entries(FX.programs)) {
    put(address, p.program);
    put(p.programData.address, p.programData);
  }
  for (const [k, v] of Object.entries(override)) (v === null ? accounts.delete(k) : accounts.set(k, v));
  const calls = [];
  const fetchImpl = fn(async (_url, init) => {
    const { method, params } = JSON.parse(init.body);
    calls.push({ method, n: params[0]?.length, slice: params[1]?.dataSlice });
    if (fail) return new Response("upstream down", { status: 503 });
    if (method !== "getMultipleAccounts") throw new Error(`unexpected ${method}`);
    const slice = params[1]?.dataSlice;
    const value = params[0].map((a) => {
      const v = accounts.get(a);
      if (!v) return null;
      let data = Buffer.from(v.data, "base64");
      if (slice) data = data.subarray(slice.offset, slice.offset + slice.length);
      return { owner: v.owner, executable: v.executable, lamports: v.lamports, space: v.space, data: [data.toString("base64"), "base64"] };
    });
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { context: { slot: FX.slot }, value } }), { status: 200 });
  });
  return { fetchImpl, calls };
}
