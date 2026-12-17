// The few parts of @solana/web3.js and @solana/spl-token that the site's own Jupiter check
// (frontend/src/lib/solana/swap/jupiterTxGuard.ts) uses, in plain Node with no package, so
// the swap alarm (swapBuildWatch.mjs) can run that file unchanged on a bare runner.
// siteSwapGuard.mjs points the guard's two imports here; nothing else should import them.
//
// Each piece follows the library it stands in for (web3.js 1.98: PublicKey, the
// VersionedTransaction and message readers; spl-token 0.4: getAssociatedTokenAddressSync), and
// swapBuild.test.mjs proves it on real data: it derives the Squads vault's three fee accounts
// exactly as scripts/addresses.json records them, and the guard passes the transactions Jupiter
// really built (frontend/src/lib/solana/swap/__fixtures__/jupiterLive.ts).

import { createHash } from 'node:crypto';

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function base58Encode(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = '';
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = `1${s}`;
  }
  return s;
}

export function base58Decode(s) {
  let n = 0n;
  for (const c of s) {
    const i = B58.indexOf(c);
    if (i < 0) throw new Error('Non-base58 character');
    n = n * 58n + BigInt(i);
  }
  const out = [];
  while (n > 0n) {
    out.unshift(Number(n % 256n));
    n /= 256n;
  }
  for (const c of s) {
    if (c !== '1') break;
    out.unshift(0);
  }
  return Uint8Array.from(out);
}

// ed25519: is a 32-byte string a point on the curve? (@noble/curves ExtendedPoint.fromHex,
// RFC 8032 decoding, which is what web3.js's PublicKey.isOnCurve asks.) A program address is
// a hash that is NOT on it.
const P = 2n ** 255n - 19n;
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const SQRT_M1 = 19681161376707505956807079304988542015446066515923890162744021073123829784752n;
const mod = (a) => {
  const r = a % P;
  return r >= 0n ? r : r + P;
};
function pow(b, e) {
  let r = 1n;
  let x = mod(b);
  let k = e;
  while (k > 0n) {
    if (k & 1n) r = (r * x) % P;
    x = (x * x) % P;
    k >>= 1n;
  }
  return r;
}

export function isOnCurve(bytes) {
  if (bytes.length !== 32) return false;
  const last = bytes[31];
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? last & 0x7f : bytes[i]);
  if (y >= P) return false;
  const y2 = mod(y * y);
  const u = mod(y2 - 1n);
  const v = mod(D * y2 + 1n);
  const v3 = mod(v * v * v);
  const v7 = mod(v3 * v3 * v);
  let x = mod(u * v3 * pow(u * v7, (P - 5n) / 8n));
  const vx2 = mod(v * x * x);
  const root1 = vx2 === u;
  const root2 = vx2 === mod(-u);
  if (!root1 && !root2) return false;
  if (!root1) x = mod(x * SQRT_M1);
  if (x === 0n && (last & 0x80) !== 0) return false;
  return true;
}

export class PublicKey {
  constructor(value) {
    let bytes;
    if (value instanceof PublicKey) bytes = value.toBytes();
    else if (typeof value === 'string') bytes = base58Decode(value);
    else if (value instanceof Uint8Array || Array.isArray(value)) bytes = Uint8Array.from(value);
    else throw new Error('Invalid public key input');
    if (bytes.length !== 32) throw new Error('Invalid public key input');
    this._bytes = bytes;
  }

  toBytes() {
    return Uint8Array.from(this._bytes);
  }

  toBuffer() {
    return Buffer.from(this._bytes);
  }

  toBase58() {
    return base58Encode(this._bytes);
  }

  toString() {
    return this.toBase58();
  }

  toJSON() {
    return this.toBase58();
  }

  equals(other) {
    return Buffer.from(this._bytes).equals(Buffer.from(other.toBytes()));
  }

  static isOnCurve(bytes) {
    return isOnCurve(bytes instanceof PublicKey ? bytes.toBytes() : Uint8Array.from(bytes));
  }

  static createProgramAddressSync(seeds, programId) {
    const parts = [];
    for (const seed of seeds) {
      if (seed.length > 32) throw new TypeError('Max seed length exceeded');
      parts.push(Buffer.from(seed));
    }
    parts.push(programId.toBuffer(), Buffer.from('ProgramDerivedAddress'));
    const hash = createHash('sha256').update(Buffer.concat(parts)).digest();
    if (isOnCurve(hash)) throw new Error('Invalid seeds, address must fall off the curve');
    return new PublicKey(hash);
  }

  static findProgramAddressSync(seeds, programId) {
    for (let nonce = 255; nonce >= 0; nonce--) {
      try {
        return [PublicKey.createProgramAddressSync([...seeds, Buffer.from([nonce])], programId), nonce];
      } catch (e) {
        if (e instanceof TypeError) throw e;
      }
    }
    throw new Error('Unable to find a viable program address nonce');
  }
}

// The wire format: web3.js's decodeLength, guardedShift and guardedSplice, on a byte array.
function decodeLength(bytes) {
  let len = 0;
  let size = 0;
  for (;;) {
    const elem = bytes.shift();
    len |= (elem & 0x7f) << (size * 7);
    size += 1;
    if ((elem & 0x80) === 0) break;
  }
  return len;
}
function shift(bytes) {
  if (bytes.length === 0) throw new Error('Reached end of buffer unexpectedly');
  return bytes.shift();
}
function splice(bytes, count) {
  if (count > bytes.length) throw new Error('Reached end of buffer unexpectedly');
  return bytes.splice(0, count);
}

function readMessage(bytes) {
  const prefix = bytes[0];
  const versioned = (prefix & 0x80) !== 0;
  if (versioned) {
    shift(bytes);
    const version = prefix & 0x7f;
    if (version !== 0) throw new Error(`Transaction message version ${version} deserialization is not supported`);
  }
  const header = { numRequiredSignatures: shift(bytes), numReadonlySignedAccounts: shift(bytes), numReadonlyUnsignedAccounts: shift(bytes) };
  const staticAccountKeys = [];
  for (let i = decodeLength(bytes); i > 0; i--) staticAccountKeys.push(new PublicKey(splice(bytes, 32)));
  const recentBlockhash = base58Encode(splice(bytes, 32));
  const compiledInstructions = [];
  for (let i = decodeLength(bytes); i > 0; i--) {
    const programIdIndex = shift(bytes);
    const accountKeyIndexes = splice(bytes, decodeLength(bytes));
    const data = Uint8Array.from(splice(bytes, decodeLength(bytes)));
    compiledInstructions.push({ programIdIndex, accountKeyIndexes, data });
  }
  const addressTableLookups = [];
  if (versioned) {
    for (let i = decodeLength(bytes); i > 0; i--) {
      const accountKey = new PublicKey(splice(bytes, 32));
      const writableIndexes = splice(bytes, decodeLength(bytes));
      const readonlyIndexes = splice(bytes, decodeLength(bytes));
      addressTableLookups.push({ accountKey, writableIndexes, readonlyIndexes });
    }
  }
  return { version: versioned ? 0 : 'legacy', header, staticAccountKeys, recentBlockhash, compiledInstructions, addressTableLookups };
}

export class VersionedTransaction {
  constructor(message, signatures) {
    if (signatures.length !== message.header.numRequiredSignatures) {
      throw new Error('Expected signatures length to be equal to the number of required signatures');
    }
    this.message = message;
    this.signatures = signatures;
  }

  static deserialize(serialized) {
    const bytes = [...serialized];
    const signatures = [];
    for (let i = decodeLength(bytes); i > 0; i--) signatures.push(Uint8Array.from(splice(bytes, 64)));
    return new VersionedTransaction(readMessage(bytes), signatures);
  }
}

// @solana/spl-token
export const TOKEN_PROGRAM_ID = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
export const TOKEN_2022_PROGRAM_ID = new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');
export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
export const NATIVE_MINT = new PublicKey('So11111111111111111111111111111111111111112');

export function getAssociatedTokenAddressSync(mint, owner, allowOwnerOffCurve = false, programId = TOKEN_PROGRAM_ID, associatedTokenProgramId = ASSOCIATED_TOKEN_PROGRAM_ID) {
  if (!allowOwnerOffCurve && !PublicKey.isOnCurve(owner.toBuffer())) throw new Error('TokenOwnerOffCurveError');
  const [address] = PublicKey.findProgramAddressSync([owner.toBuffer(), programId.toBuffer(), mint.toBuffer()], associatedTokenProgramId);
  return address;
}
