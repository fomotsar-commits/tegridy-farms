// @vitest-environment node
// The public reward funds (owner, 2026-12-09) are named in /api/vault-queue before draft #1465 adds
// their record rows: each name must sit on the multisig's own vault at its index, derived here as
// Squads v4 derives it (seeds "multisig", the multisig, "vault", the index). Vault 0 checks the
// method against the vault the record does have. In the node environment: jsdom's typed arrays
// break the derivation's curve check.
import { describe, it, expect } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { KNOWN_ACCOUNTS, VAULT_FUNDS, MULTISIG, SQUADS_PROGRAM, VAULT } from "../vault-queue.js";

const vaultAt = (i) =>
  PublicKey.findProgramAddressSync([Buffer.from("multisig"), new PublicKey(MULTISIG).toBuffer(), Buffer.from("vault"), Buffer.from([i])], new PublicKey(SQUADS_PROGRAM))[0].toBase58();

describe("the reward funds are the multisig's vaults 1 and 2", () => {
  it("vault 0 derives to the team's vault: the method holds", () => {
    expect(vaultAt(0)).toBe(VAULT);
  });

  it.each(Object.entries(VAULT_FUNDS))("%s is the multisig's vault %i, at its whole address", (id, index) => {
    const named = Object.entries(KNOWN_ACCOUNTS).filter(([, v]) => v.id === id).map(([address]) => address);
    expect(named).toEqual([vaultAt(index)]);
  });
});
