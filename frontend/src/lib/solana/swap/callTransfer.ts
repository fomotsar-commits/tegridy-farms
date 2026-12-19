/**
 * THE CALL's cut inside the buyer's one signature (the island's answer forty §2; the owner's word
 * 2026-11-29): Jupiter's swap, with ONE SystemProgram transfer of the cut from the buyer to the caller
 * added after it, the call's key on it as a third, read-only account so the chain lists the call's buys.
 *
 * Bytes are patched in place, as walletGuardRoom.ts does: the transaction is unsigned, and no web3.js
 * encoder runs (it fails under jsdom, where page tests build swaps). The caller joins the writable keys,
 * the call's key (and the System program, when the swap names none) the read-only ones; every index an
 * instruction holds moves with them, the lookup tables' too, and the tables themselves are untouched.
 * Anything it cannot add exactly comes back null, and the buy goes without the cut.
 */
import { base58 } from '@scure/base';

/** Compute units added to the swap's limit for the transfer (a System transfer uses 150). */
export const CALL_TRANSFER_UNITS = 300;

/** Solana's largest transaction, in bytes, with its signature. */
export const TX_SIZE_LIMIT = 1232;

/** The most accounts one transaction may lock (the runtime's limit), the tables' included. */
export const TX_ACCOUNT_LIMIT = 64;

const MAX_COMPUTE_UNITS = 1_400_000;
const SYSTEM = new Uint8Array(32);
const COMPUTE_BUDGET = base58.decode('ComputeBudget111111111111111111111111111111');

export interface CallTransfer {
  /** The buyer: the transaction's fee payer and only signer. */
  payer: string;
  caller: string;
  /** The call's key (lib/call/callKey.ts). */
  reference: string;
  lamports: bigint;
}

interface Parsed {
  sigs: number;
  versioned: boolean;
  header: [number, number, number];
  keys: Uint8Array[];
  blockhash: Uint8Array;
  ixs: { program: number; accounts: number[]; data: Uint8Array }[];
  /** v0's lookup tables, as bytes: copied unchanged. */
  lookups: Uint8Array;
  /** How many accounts the tables load. */
  loaded: number;
}

/** Solana's compact length: 1 to 3 bytes, 7 bits each. */
function shortvec(b: Uint8Array, at: number): [value: number, next: number] | null {
  let value = 0;
  for (let i = 0; i < 3; i++) {
    const byte = b[at + i];
    if (byte === undefined) return null;
    value |= (byte & 0x7f) << (7 * i);
    if ((byte & 0x80) === 0) return [value, at + i + 1];
  }
  return null;
}

function encodeShortvec(n: number): number[] {
  const out: number[] = [];
  let v = n;
  for (;;) {
    const byte = v & 0x7f;
    v >>= 7;
    if (v === 0) {
      out.push(byte);
      return out;
    }
    out.push(byte | 0x80);
  }
}

function fromB64(b64: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

function toB64(b: Uint8Array): string {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
}

const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

function keyBytes(k: string): Uint8Array | null {
  try {
    const b = base58.decode(k);
    return b.length === 32 ? b : null;
  } catch {
    return null;
  }
}

function parse(b: Uint8Array): Parsed | null {
  const s = shortvec(b, 0);
  if (!s) return null;
  const [sigs] = s;
  let at = s[1] + 64 * sigs;
  if (at > b.length) return null;
  // Signed already: a changed message would void the signature.
  if (b.subarray(s[1], at).some((x) => x !== 0)) return null;
  const prefix = b[at];
  if (prefix === undefined) return null;
  const versioned = (prefix & 0x80) !== 0;
  if (versioned) {
    if ((prefix & 0x7f) !== 0) return null; // only v0 and legacy are read
    at += 1;
  }
  const h0 = b[at];
  const h1 = b[at + 1];
  const h2 = b[at + 2];
  if (h0 === undefined || h1 === undefined || h2 === undefined) return null;
  at += 3;
  const k = shortvec(b, at);
  if (!k) return null;
  at = k[1];
  const keys: Uint8Array[] = [];
  for (let i = 0; i < k[0]; i++, at += 32) {
    if (at + 32 > b.length) return null;
    keys.push(b.slice(at, at + 32));
  }
  if (at + 32 > b.length) return null;
  const blockhash = b.slice(at, at + 32);
  at += 32;
  const n = shortvec(b, at);
  if (!n) return null;
  at = n[1];
  const ixs: Parsed['ixs'] = [];
  for (let i = 0; i < n[0]; i++) {
    const program = b[at];
    if (program === undefined) return null;
    const a = shortvec(b, at + 1);
    if (!a || a[1] + a[0] > b.length) return null;
    const accounts = Array.from(b.subarray(a[1], a[1] + a[0]));
    const d = shortvec(b, a[1] + a[0]);
    if (!d || d[1] + d[0] > b.length) return null;
    ixs.push({ program, accounts, data: b.slice(d[1], d[1] + d[0]) });
    at = d[1] + d[0];
  }
  let lookups = new Uint8Array(0);
  let loaded = 0;
  if (versioned) {
    const start = at;
    const t = shortvec(b, at);
    if (!t) return null;
    at = t[1];
    for (let i = 0; i < t[0]; i++) {
      at += 32;
      for (let side = 0; side < 2; side++) {
        const l = shortvec(b, at);
        if (!l || l[1] + l[0] > b.length) return null;
        loaded += l[0];
        at = l[1] + l[0];
      }
    }
    lookups = b.slice(start, at);
  }
  if (at !== b.length) return null;
  if (sigs !== h0 || sigs < 1 || h1 >= sigs || h0 + h2 > keys.length) return null;
  return { sigs, versioned, header: [h0, h1, h2], keys, blockhash, ixs, lookups, loaded };
}

/**
 * The swap with the cut's transfer added, as base64, or null when it cannot be added exactly: signed
 * bytes, bytes that are not a transaction, a payer that is not its signer, a caller or a key already in
 * it, a cut of nothing.
 */
export function withCallTransfer(b64: string, t: CallTransfer): string | null {
  const b = fromB64(b64);
  if (!b || t.lamports <= 0n || t.lamports >= 2n ** 64n) return null;
  const p = parse(b);
  const payer = keyBytes(t.payer);
  const caller = keyBytes(t.caller);
  const reference = keyBytes(t.reference);
  if (!p || !payer || !caller || !reference) return null;
  if (!same(p.keys[0]!, payer) || same(caller, payer) || same(reference, payer) || same(caller, reference)) return null;
  if (p.keys.some((k) => same(k, caller) || same(k, reference))) return null;

  const [nReq, nRoSigned, nRoUnsigned] = p.header;
  const k = p.keys.length;
  const systemAt = p.keys.findIndex((x) => same(x, SYSTEM));
  const added = systemAt < 0 ? 3 : 2;
  // The caller closes the writable keys; the call's key (then the System program) ends the read-only ones.
  const insertAt = k - nRoUnsigned;
  const moved = (i: number): number => (i < insertAt ? i : i < k ? i + 1 : i + added);
  const keys = [...p.keys.slice(0, insertAt), caller, ...p.keys.slice(insertAt), reference, ...(systemAt < 0 ? [SYSTEM] : [])];
  const system = systemAt < 0 ? k + 2 : moved(systemAt);
  if (keys.length + p.loaded - 1 > 255) return null;

  const data = new Uint8Array(12);
  const view = new DataView(data.buffer);
  view.setUint32(0, 2, true);
  view.setBigUint64(4, t.lamports, true);
  const ixs = p.ixs.map((ix) => {
    let d = ix.data;
    if (same(p.keys[ix.program] ?? new Uint8Array(0), COMPUTE_BUDGET) && d.length === 5 && d[0] === 2) {
      d = d.slice();
      const dv = new DataView(d.buffer);
      dv.setUint32(1, Math.min(dv.getUint32(1, true) + CALL_TRANSFER_UNITS, MAX_COMPUTE_UNITS), true);
    }
    return { program: moved(ix.program), accounts: ix.accounts.map(moved), data: d };
  });
  ixs.push({ program: system, accounts: [0, insertAt, k + 1], data });

  const out: number[] = [...encodeShortvec(p.sigs), ...new Array<number>(64 * p.sigs).fill(0)];
  if (p.versioned) out.push(0x80);
  out.push(nReq, nRoSigned, nRoUnsigned + added - 1, ...encodeShortvec(keys.length));
  for (const key of keys) out.push(...key);
  out.push(...p.blockhash, ...encodeShortvec(ixs.length));
  for (const ix of ixs) out.push(ix.program, ...encodeShortvec(ix.accounts.length), ...ix.accounts, ...encodeShortvec(ix.data.length), ...ix.data);
  out.push(...p.lookups);
  return toB64(Uint8Array.from(out));
}

/** A transaction's length in bytes, its signatures included; null when it is not base64. */
export function txSize(b64: string): number | null {
  return fromB64(b64)?.length ?? null;
}

/** Every account a transaction names, its tables' included; null when it cannot be read. */
export function txAccounts(b64: string): number | null {
  const b = fromB64(b64);
  const p = b ? parse(b) : null;
  return p ? p.keys.length + p.loaded : null;
}

/** Does it fit one transaction: Solana's 1,232 bytes and the runtime's 64 accounts. */
export function fitsOneTx(b64: string): boolean {
  const size = txSize(b64);
  const accounts = txAccounts(b64);
  return size !== null && accounts !== null && size <= TX_SIZE_LIMIT && accounts <= TX_ACCOUNT_LIMIT;
}
