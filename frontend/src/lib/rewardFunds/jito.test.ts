// @vitest-environment node
// Jito's distributor, our encoding against real mainnet transactions (jito.fixtures.json):
// each instruction rebuilt from its decoded arguments must give the same bytes and the same
// accounts, and a real wallet's proof must walk to the real list's root.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { JITO_DISTRIBUTOR } from './constants.js';
import { TAG, claimStatusPda, classicAta, clawbackIx, decodeDistributor, distributorPda, newClaimIx, newDistributorIx, setAdminIx } from './jito.js';
import { toHex, verifyClaim } from './merkle.js';

type Found = { signature: string; data: string; accounts: string[]; distributor: { owner: string; data: string } };
const F = JSON.parse(readFileSync(new URL('./jito.fixtures.json', import.meta.url), 'utf-8')) as Record<'new_claim' | 'new_distributor' | 'clawback', Found>;
const dist = (k: keyof typeof F) => decodeDistributor(Buffer.from(F[k].distributor.data, 'base64'));
const asKeys = (ix: { keys: { pubkey: { toBase58(): string } }[] }) => ix.keys.map((k) => k.pubkey.toBase58());
const tag = (s: string) => createHash('sha256').update(s).digest().subarray(0, 8).toString('hex');

describe("Jito's distributor", () => {
  it('uses Anchor\'s tags', () => {
    expect(TAG.newDistributor).toBe(tag('global:new_distributor'));
    expect(TAG.newClaim).toBe(tag('global:new_claim'));
    expect(TAG.clawback).toBe(tag('global:clawback'));
    expect(TAG.setAdmin).toBe(tag('global:set_admin'));
    expect(TAG.distributorAccount).toBe(tag('account:MerkleDistributor'));
    expect(TAG.claimStatusAccount).toBe(tag('account:ClaimStatus'));
  });

  it('reads real distributor accounts, each at the address its mint and version give', () => {
    for (const k of ['new_claim', 'new_distributor', 'clawback'] as const) {
      expect(F[k].distributor.owner).toBe(JITO_DISTRIBUTOR);
      const d = dist(k);
      expect(distributorPda(d.mint, d.version).toBase58()).toBe(F[k].accounts[0]);
      expect(d.tokenVault).toBe(classicAta(F[k].accounts[0], d.mint).toBase58());
      expect(d.totalAmountClaimed <= d.maxTotalClaim).toBe(true);
      expect(d.numNodesClaimed <= d.maxNumNodes).toBe(true);
    }
    expect(dist('clawback').clawedBack).toBe(true);
  });

  it('new_distributor: the same bytes and accounts as a real one', () => {
    const real = F.new_distributor;
    const b = Buffer.from(real.data, 'hex');
    const ix = newDistributorIx({
      version: b.readBigUInt64LE(8),
      root: b.subarray(16, 48).toString('hex'),
      maxTotalClaim: b.readBigUInt64LE(48),
      maxNumNodes: b.readBigUInt64LE(56),
      startTs: b.readBigInt64LE(64),
      endTs: b.readBigInt64LE(72),
      clawbackStartTs: b.readBigInt64LE(80),
      mint: real.accounts[2],
      clawbackReceiver: real.accounts[1],
      admin: real.accounts[4],
    });
    expect(Buffer.from(ix.data).toString('hex')).toBe(real.data);
    expect(asKeys(ix)).toEqual(real.accounts);
    expect(ix.keys[4].isSigner).toBe(true);
  });

  it('new_claim: the same bytes and accounts as a real one, and its proof walks to the real root', async () => {
    const real = F.new_claim;
    const b = Buffer.from(real.data, 'hex');
    const amount = b.readBigUInt64LE(8);
    expect(b.readBigUInt64LE(16)).toBe(0n); // nothing locked, as every claim of ours
    const n = b.readUInt32LE(24);
    const proof = Array.from({ length: n }, (_, i) => b.subarray(28 + 32 * i, 60 + 32 * i).toString('hex'));
    const d = dist('new_claim');
    const claimant = real.accounts[4];
    const ix = newClaimIx({ distributor: real.accounts[0], mint: d.mint, claimant, amount, proof });
    expect(Buffer.from(ix.data).toString('hex')).toBe(real.data);
    expect(asKeys(ix)).toEqual(real.accounts);
    expect(real.accounts[1]).toBe(claimStatusPda(claimant, real.accounts[0]).toBase58());
    expect(await verifyClaim(d.root, claimant, amount, proof)).toBe(true);
    expect(await verifyClaim(d.root, claimant, amount + 1n, proof)).toBe(false);
  });

  it('clawback: the same bytes and accounts as a real one', () => {
    const real = F.clawback;
    const d = dist('clawback');
    const ix = clawbackIx({ distributor: real.accounts[0], mint: d.mint, receiver: real.accounts[2], signer: real.accounts[3] });
    expect(Buffer.from(ix.data).toString('hex')).toBe(real.data);
    expect(asKeys(ix)).toEqual(real.accounts);
    expect(real.accounts[2]).toBe(d.clawbackReceiver);
  });

  it('set_admin hands the list to a fund, signed by the wallet that made it', () => {
    const ix = setAdminIx({ distributor: F.new_claim.accounts[0], admin: F.new_claim.accounts[4], newAdmin: 'DJzJnSdybNQEBmrKJC17zJ4RJ7rHbXoznyrxwrhwDHqk' });
    expect(toHex(ix.data)).toBe(TAG.setAdmin);
    expect(ix.keys.map((k) => [k.isSigner, k.isWritable])).toEqual([
      [false, true],
      [true, true],
      [false, true],
    ]);
  });
});
