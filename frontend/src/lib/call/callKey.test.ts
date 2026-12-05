// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { base58 } from '@scure/base';
import { PublicKey } from '@solana/web3.js';
import { callKey, callPath, isCallSignature } from './callKey';

// A signature's shape: 64 bytes in base58.
const SIG = base58.encode(Uint8Array.from({ length: 64 }, (_, i) => i + 1));

describe('the call’s key: one fixed key per call, from its link alone', () => {
  it('is sha256 of the call’s own path, as a public key: anyone with the link can list the answers', () => {
    const want = new PublicKey(createHash('sha256').update(`memetics.finance/call/${SIG}`).digest()).toBase58();
    expect(callKey(SIG)).toBe(want);
  });

  it('is the same key every time, and a different one for another call', () => {
    expect(callKey(SIG)).toBe(callKey(SIG));
    const other = base58.encode(new Uint8Array(64).fill(7));
    expect(callKey(other)).not.toBe(callKey(SIG));
  });

  it('the path a call is shared under', () => {
    expect(callPath(SIG)).toBe(`/call/${SIG}`);
  });
});

describe('only a transaction signature is a call', () => {
  it('takes 64 bytes in base58', () => {
    expect(isCallSignature(SIG)).toBe(true);
    expect(isCallSignature(base58.encode(new Uint8Array(64).fill(1)))).toBe(true);
  });

  it('refuses an address, a short string, bad base58 and padding', () => {
    expect(isCallSignature('7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump')).toBe(false);
    expect(isCallSignature('')).toBe(false);
    expect(isCallSignature(`${SIG}0`)).toBe(false);
    expect(isCallSignature(` ${SIG}`)).toBe(false);
    expect(isCallSignature('z'.repeat(90))).toBe(false);
    expect(callKey('not-a-signature')).toBeNull();
  });
});
