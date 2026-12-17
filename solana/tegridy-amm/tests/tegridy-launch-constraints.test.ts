/**
 * Runtime tests for tegridy-launch's SECURITY CONSTRAINTS.
 *
 * These exist because `cargo check` proves an Anchor constraint compiles and sits
 * in the right Accounts context — it does NOT prove the constraint rejects at
 * runtime. Every check below came out of the 2026-07-29 adversarial review, which
 * found one critical and three medium defects in code that type-checked cleanly.
 *
 * ## Every test has a positive control, deliberately
 *
 * A reject-path test that fails for an unrelated reason (wrong account order, a
 * missing signer, insufficient lamports) passes vacuously and looks like proof.
 * That exact trap already bit this project once: a CI build step went green
 * having compiled nothing. So each constraint is exercised BOTH ways — the happy
 * path must succeed with the same scaffolding, otherwise the rejection tells us
 * nothing about the constraint we think we are testing.
 *
 * ## Why the IDL is loaded at runtime
 *
 * Upstream's tests import Anchor-generated types from `../target/types/...`,
 * which only exist after `anchor build`. Loading the IDL as JSON instead keeps
 * this file type-checkable without the build step — which matters because the
 * Windows dev box cannot build SBF at all (os error 1314), so these are authored
 * locally and executed in CI.
 */
import * as anchor from "@coral-xyz/anchor";
import { AnchorProvider, BN, Idl, Program } from "@coral-xyz/anchor";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createAccount,
  createAssociatedTokenAccount,
  createInitializeMintInstruction,
  createMint,
  getAssociatedTokenAddressSync,
  getMinimumBalanceForRentExemptMint,
  MINT_SIZE,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  SYSVAR_RENT_PUBKEY,
  Transaction,
} from "@solana/web3.js";
import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";
import { curveCreatedAt, waitForChainTime } from "./launch-clock";

// `create_launch` takes NO arguments. It once took a curve mode selecting between
// the constant-product shape and a segmented (Meteora) one; that mode was removed
// before it ever priced a lamport — see GlobalConfig in state.rs. Every economic
// term now comes from the global config, which is gated at config time.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyProgram = Program<Idl>;

const GLOBAL_SEED = Buffer.from("global");
const CURVE_SEED = Buffer.from("curve");
const VAULT_SEED = Buffer.from("vault");

/** Curve parameters used across the suite. Chosen so the graduation target is
 *  comfortably reachable: max real SOL = V_s * S / V_t (see curve.rs). */
const V_SOL = new BN(30).mul(new BN(LAMPORTS_PER_SOL));
const SUPPLY = new BN("1000000000000000");
/** The platform reserve: 3.69% of every launch's supply, carved from the curve's
 *  share and paid to the treasury when the launch is created. See design note 8 in
 *  lib.rs. */
const PLATFORM_RESERVE_BPS = new BN(369);
/** 369 bps of SUPPLY, rounded down — what each launch carves. */
const CARVE = SUPPLY.mul(PLATFORM_RESERVE_BPS).div(new BN(10_000));
/** What the curve may actually sell. */
const CURVE_SUPPLY = SUPPLY.sub(CARVE);
/** 1.073e15 scaled by the same (1 - 3.69%) as the supply — the operator retune.
 *  Scaling both keeps every continuity target below unchanged (curve.rs,
 *  `scaling_virtual_tokens_with_the_carve_keeps_the_continuity_target`). */
const V_TOK = new BN("1033406300000000");
const TRADE_FEE_BPS = new BN(100);
/** Creator's share OF THE FEE, in bps of the fee. 4,800 = EXACT PARITY with the
 *  live Meteora partner config's 48 bps, per CREATOR_FEE_SPEC.md §1 — so the
 *  creator-facing claim is checkable against something public rather than taken
 *  on trust, and our own net rises from 32 bps (DBC, after Meteora's 20% leg) to
 *  52 bps here because there is no third party to pay. */
const CREATOR_FEE_SHARE_BPS = new BN(4800);
/** V_s*S/V_t is ~27.9 SOL here, so 10 SOL is safely under the ceiling. */
// The continuity target for V_SOL=30 with a 0.5 SOL reserve: the launch lists at
// the price its last curve buyer paid. Deliberately not a round number — a +-5%
// PRICE band is only about +-0.7% in the TARGET, so this comes from
// curve::continuity_target rather than from picking something tidy.
const GRAD_TARGET = new BN(11_544_610_844);
/** Raised on top of the target to pay cp-swap's create_pool_fee + rent on the five
 *  accounts it creates. See MIGRATE_DESIGN.md; the ceiling check covers target+reserve. */
const MIGRATION_RESERVE = new BN(LAMPORTS_PER_SOL).div(new BN(2));
/** cp-swap program + AmmConfig. Zero here: these tests never migrate, and
 *  migrate_to_amm refuses to run while either is zero — which is the intended
 *  posture until an operator creates the AmmConfig. */
const ZERO_PK = SystemProgram.programId;

function loadProgram(provider: AnchorProvider): AnyProgram {
  const idlPath = path.resolve(__dirname, "../target/idl/tegridy_launch.json");
  const idl = JSON.parse(fs.readFileSync(idlPath, "utf8")) as Idl;
  return new Program(idl, provider) as AnyProgram;
}

function globalPda(programId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([GLOBAL_SEED], programId)[0];
}

function curvePda(programId: PublicKey, mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([CURVE_SEED, mint.toBuffer()], programId)[0];
}

function vaultPda(programId: PublicKey, mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([VAULT_SEED, mint.toBuffer()], programId)[0];
}

/** The treasury's associated token account for a launch: where `create_launch`
 *  pays the platform reserve (design note 8 in lib.rs). */
function treasuryAta(mint: PublicKey, recipient: PublicKey): PublicKey {
  return getAssociatedTokenAddressSync(mint, recipient, true);
}

/**
 * Create an SPL mint with the caller as mint authority and, optionally, a freeze
 * authority. The freeze-authority variant is the whole point of the critical
 * test below — `createMint` with a non-null freezeAuthority is exactly what an
 * attacking creator would do.
 */
async function makeMint(
  provider: AnchorProvider,
  payer: Keypair,
  freezeAuthority: PublicKey | null
): Promise<PublicKey> {
  return createMint(
    provider.connection,
    payer,
    payer.publicKey, // mint authority — create_launch requires this to be the creator
    freezeAuthority,
    9
  );
}

async function fund(provider: AnchorProvider, to: PublicKey, sol: number): Promise<void> {
  const sig = await provider.connection.requestAirdrop(to, sol * LAMPORTS_PER_SOL);
  const bh = await provider.connection.getLatestBlockhash();
  await provider.connection.confirmTransaction({ signature: sig, ...bh }, "confirmed");
}

/**
 * Assert a promise rejects, and that the error names the expected Anchor error.
 *
 * The success check sits OUTSIDE the try. It used to be an `assert.fail` inside it,
 * whose own AssertionError was caught by the `catch` below — and its message names
 * `code`, so the `include` passed. Every reject test in this file therefore passed
 * even when the transaction SUCCEEDED; the mutation check for the reserve-only
 * re-check in `update_global` is what exposed it.
 */
async function expectAnchorError(p: Promise<unknown>, code: string): Promise<void> {
  let rejected: unknown = undefined;
  try {
    await p;
  } catch (e) {
    rejected = e ?? new Error("rejected with no error value");
  }
  if (rejected === undefined) {
    assert.fail(`expected the transaction to be rejected with ${code}, but it succeeded`);
  }
  const msg = String(rejected);
  assert.include(
    msg,
    code,
    `rejected, but not with ${code} — the constraint under test may not be what fired. Got: ${msg}`
  );
}

describe("tegridy-launch security constraints", () => {
  anchor.setProvider(anchor.AnchorProvider.env());
  const provider = anchor.getProvider() as AnchorProvider;
  const program = loadProgram(provider);
  const deployer = anchor.Wallet.local().payer;
  const feeRecipient = Keypair.generate().publicKey;

  /** Every CreateLaunch account. The last three pay the platform reserve at launch:
   *  the config's fee_recipient and its ATA for this mint. The reserve tests below
   *  override them to probe the recipient constraints. */
  const launchAccounts = (creator: PublicKey, mint: PublicKey) => ({
    creator,
    global: globalPda(program.programId),
    mint,
    curve: curvePda(program.programId, mint),
    curveVault: vaultPda(program.programId, mint),
    tokenProgram: TOKEN_PROGRAM_ID,
    systemProgram: SystemProgram.programId,
    rent: SYSVAR_RENT_PUBKEY,
    feeRecipient,
    treasuryToken: treasuryAta(mint, feeRecipient),
    associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
  });

  // ─── initialize_global: ORDER MATTERS, deliberately ───────────────────────
  //
  // `global` is a SINGLETON PDA, so the deployer gate can only be observed while
  // that account does not yet exist. Once it does, `init` fails first with System
  // program error 0x0 ("account already in use") and Anchor never reaches the
  // `address = deployer::ID` constraint — an earlier version of this suite
  // initialized in a `before` hook and its reject-path test was therefore
  // meaningless, passing on the collision rather than on the gate.
  //
  // So these two run FIRST, in this order, and the rest of the suite depends on
  // the second having succeeded. Mocha preserves declaration order.

  it("initialize_global rejects a signer that is not the designated deployer", async () => {
    const impostor = Keypair.generate();
    await fund(provider, impostor.publicKey, 5);

    await expectAnchorError(
      program.methods
        .initializeGlobal(TRADE_FEE_BPS, CREATOR_FEE_SHARE_BPS, V_SOL, V_TOK, SUPPLY, GRAD_TARGET, MIGRATION_RESERVE, ZERO_PK, ZERO_PK, PLATFORM_RESERVE_BPS)
        .accountsPartial({
          authority: impostor.publicKey,
          feeRecipient,
          global: globalPda(program.programId),
          systemProgram: SystemProgram.programId,
        })
        .signers([impostor])
        .rpc(),
      "NotDeployAuthority"
    );
  });

  it("initialize_global rejects a platform reserve above the 10% cap", async () => {
    // The designated deployer this time, so ONLY the cap can reject it. Runs before
    // the successful init below for the same singleton reason as the test above.
    // 1,000 bps is the cap (inclusive, as on the EVM); 1,001 must fail.
    await expectAnchorError(
      program.methods
        .initializeGlobal(TRADE_FEE_BPS, CREATOR_FEE_SHARE_BPS, V_SOL, V_TOK, SUPPLY, GRAD_TARGET, MIGRATION_RESERVE, ZERO_PK, ZERO_PK, new BN(1_001))
        .accountsPartial({
          authority: deployer.publicKey,
          feeRecipient,
          global: globalPda(program.programId),
          systemProgram: SystemProgram.programId,
        })
        .rpc(),
      "InvalidParameter"
    );
  });

  it("initialize_global succeeds for the designated deployer", async () => {
    // POSITIVE CONTROL for the above, and setup for everything below. The program
    // is built with --features devnet, whose `deployer` key is the local wallet; a
    // default build embeds a fail-closed sentinel and cannot be initialized at all.
    await program.methods
      .initializeGlobal(TRADE_FEE_BPS, CREATOR_FEE_SHARE_BPS, V_SOL, V_TOK, SUPPLY, GRAD_TARGET, MIGRATION_RESERVE, ZERO_PK, ZERO_PK, PLATFORM_RESERVE_BPS)
      .accountsPartial({
        authority: deployer.publicKey,
        feeRecipient,
        global: globalPda(program.programId),
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    const g: any = await (program.account as any).globalConfig.fetch(globalPda(program.programId));
    assert.equal(g.authority.toBase58(), deployer.publicKey.toBase58());
    // POSITIVE CONTROL for the cap test above: the intended 369 is accepted and stored.
    assert.equal(g.platformReserveBps.toString(), PLATFORM_RESERVE_BPS.toString());
  });

  // ─── CRITICAL: freeze authority ────────────────────────────────────────────

  describe("create_launch rejects a mint carrying a freeze authority", () => {
    /**
     * The critical finding. Revoking MINT authority is not enough: a retained
     * FREEZE authority lets the creator freeze `curve_vault` — a deterministic
     * PDA, so its address is known from creation. The vault is the source of
     * every buy transfer and the destination of every sell, so freezing it bricks
     * both and locks 100% of raised SOL with no recovery path.
     */
    it("rejects it", async () => {
      const creator = Keypair.generate();
      await fund(provider, creator.publicKey, 5);
      const mint = await makeMint(provider, creator, creator.publicKey); // freeze authority RETAINED

      await expectAnchorError(
        program.methods
          .createLaunch()
          .accountsPartial(launchAccounts(creator.publicKey, mint))
          .signers([creator])
          .rpc(),
        "MintHasFreezeAuthority"
      );
    });

    /** POSITIVE CONTROL — identical scaffolding, freeze authority absent. If this
     *  fails, the rejection above proves nothing about the freeze constraint. */
    it("accepts the same launch when there is no freeze authority", async () => {
      const creator = Keypair.generate();
      await fund(provider, creator.publicKey, 5);
      const mint = await makeMint(provider, creator, null);

      await program.methods
        .createLaunch()
        .accountsPartial(launchAccounts(creator.publicKey, mint))
        .signers([creator])
        .rpc();

      const curve = await (program.account as any).bondingCurve.fetch(
        curvePda(program.programId, mint)
      );
      assert.isFalse(curve.complete, "a fresh curve must not be complete");
      assert.equal(
        curve.realTokenReserves.toString(),
        CURVE_SUPPLY.toString(),
        "the curve may sell the supply minus the platform reserve"
      );
    });

    /** The mint authority must be gone after creation — the supply-inflation
     *  half of the anti-rug claim, which the freeze gap did NOT invalidate. */
    it("leaves the mint with no mint authority", async () => {
      const creator = Keypair.generate();
      await fund(provider, creator.publicKey, 5);
      const mint = await makeMint(provider, creator, null);

      await program.methods
        .createLaunch()
        .accountsPartial(launchAccounts(creator.publicKey, mint))
        .signers([creator])
        .rpc();

      const info = await provider.connection.getParsedAccountInfo(mint);
      const parsed = (info.value?.data as any)?.parsed?.info;
      assert.isNull(parsed?.mintAuthority, "mint authority must be revoked");
      assert.isNull(parsed?.freezeAuthority, "freeze authority must be absent");
    });
  });

  // ─── MEDIUM: graduation target reachability ────────────────────────────────

  describe("graduation target must be reachable", () => {
    /**
     * Max real SOL is capped at V_s * S / V_t because the curve prices on
     * virtual+real on both legs. A target above it yields launches that can never
     * graduate: buys eventually fail the reserve check and `graduate` never
     * qualifies. Not fund loss, but the launch never reaches the AMM.
     */
    it("rejects a target above the curve's reachable ceiling", async () => {
      // Ceiling here is ~27.9 SOL; ask for 1000.
      const unreachable = new BN(1000).mul(new BN(LAMPORTS_PER_SOL));
      await expectAnchorError(
        program.methods
          .updateGlobal(null, unreachable, null, null, null, null, null, null, null, null, null, null)
          .accountsPartial({
            global: globalPda(program.programId),
            authority: deployer.publicKey,
          })
          .rpc(),
        "GraduationTargetUnreachable"
      );
    });

    /**
     * The ceiling is on the CURVE supply (supply minus the platform reserve), not
     * the whole supply: the carve is never sold, so it can never raise SOL. Every
     * other case in this file asks for far more than either ceiling, so pricing on
     * the whole supply would pass them all. This one lands BETWEEN the two ceilings
     * (~27.96 SOL on the curve supply, ~29.03 SOL on the whole supply), where only
     * the right ceiling says "unreachable". On the whole-supply version it fails
     * later, as InsufficientLiquidity, which is the wrong reason.
     */
    it("measures the ceiling on the curve supply, not the whole supply", async () => {
      const onCurve = V_SOL.mul(CURVE_SUPPLY).div(V_TOK);
      const onTotal = V_SOL.mul(SUPPLY).div(V_TOK);
      const reserve = new BN(17).mul(new BN(LAMPORTS_PER_SOL));
      const required = GRAD_TARGET.add(reserve);
      assert.isTrue(onCurve.lte(required), "precondition: over the curve-supply ceiling");
      assert.isTrue(required.lt(onTotal), "precondition: under the whole-supply ceiling");
      await expectAnchorError(
        program.methods
          .updateGlobal(null, null, null, null, null, reserve, null, null, null, null, null, null)
          .accountsPartial({ global: globalPda(program.programId), authority: deployer.publicKey })
          .rpc(),
        "GraduationTargetUnreachable"
      );
    });

    /** POSITIVE CONTROL — a target under the ceiling is accepted. */
    it("accepts a target below the ceiling", async () => {
      const reachable = GRAD_TARGET; // under the ceiling AND price-continuous
      await program.methods
        .updateGlobal(null, reachable, null, null, null, null, null, null, null, null, null, null)
        .accountsPartial({
          global: globalPda(program.programId),
          authority: deployer.publicKey,
        })
        .rpc();

      const g = await (program.account as any).globalConfig.fetch(globalPda(program.programId));
      assert.equal(g.graduationTargetLamports.toString(), reachable.toString());

      // Restore for any later test.
      await program.methods
        .updateGlobal(null, GRAD_TARGET, null, null, null, null, null, null, null, null, null, null)
        .accountsPartial({ global: globalPda(program.programId), authority: deployer.publicKey })
        .rpc();
    });
  });

  // ─── HIGH: the AMM addresses must be reachable after initialization ────────

  describe("AMM configuration is settable after init", () => {
    /**
     * `initialize_global` accepts zero for both AMM addresses deliberately — the
     * cp-swap AmmConfig is created by a cp-swap admin action AFTER this program is
     * deployed, and THIS SUITE initializes with ZERO_PK for both. But `global` is a
     * singleton PDA, so `initialize_global` runs exactly once, and `migrate_to_amm`
     * refuses to run while either address is zero.
     *
     * There was no setter. Following that documented order therefore left migration
     * PERMANENTLY disabled, recoverable only by a program upgrade. Nothing caught it
     * because the rehearsal creates the AmmConfig first and passes real values at
     * initialization, so the zero path was never followed to its conclusion.
     */
    // A tier must be a real cp-swap fee tier (LCH-04) and no cp-swap runs in this suite:
    // the rehearsal sets one after the fact, and refuses an account that is not one.
    it("sets cp_swap_program after the fact", async () => {
      const cpProgram = Keypair.generate().publicKey;
      await program.methods
        .updateGlobal(null, null, null, null, null, null, cpProgram, null, null, null, null, null)
        .accountsPartial({ global: globalPda(program.programId), authority: deployer.publicKey })
        .rpc();
      const g: any = await (program.account as any).globalConfig.fetch(
        globalPda(program.programId)
      );
      assert.equal(g.cpSwapProgram.toBase58(), cpProgram.toBase58());
    });

    it("refuses to ZERO them — that reads as misconfiguration; `paused` is the switch", async () => {
      await expectAnchorError(
        program.methods
          .updateGlobal(null, null, null, null, null, null, ZERO_PK, null, null, null, null, null)
          .accountsPartial({ global: globalPda(program.programId), authority: deployer.publicKey })
          .rpc(),
        "InvalidParameter"
      );
    });
  });

  // ─── MEDIUM: reachability must count the migration reserve ─────────────────

  describe("reachability counts target PLUS reserve", () => {
    /**
     * Both the target and the reserve are raised by traders, so both count toward
     * the ceiling (~27.96 SOL for these parameters). `update_global` used to validate
     * the incoming target ALONE while its comment claimed to be "the same
     * reachability check as initialize_global" — so a target comfortably under the
     * ceiling could still push target+reserve past it and mint launches that can
     * never graduate. The target-only variant accepts every case below.
     */
    it("rejects a target that only breaches the ceiling once the reserve is added", async () => {
      const target = new BN(20).mul(new BN(LAMPORTS_PER_SOL)); // alone: under ~27.96
      const reserve = new BN(10).mul(new BN(LAMPORTS_PER_SOL)); // sum 30: over
      await expectAnchorError(
        program.methods
          .updateGlobal(null, target, null, null, null, reserve, null, null, null, null, null, null)
          .accountsPartial({ global: globalPda(program.programId), authority: deployer.publicKey })
          .rpc(),
        "GraduationTargetUnreachable"
      );
    });

    it("rejects a RESERVE raise that breaches the ceiling with the target untouched", async () => {
      const reserve = new BN(25).mul(new BN(LAMPORTS_PER_SOL));
      await expectAnchorError(
        program.methods
          .updateGlobal(null, null, null, null, null, reserve, null, null, null, null, null, null)
          .accountsPartial({ global: globalPda(program.programId), authority: deployer.publicKey })
          .rpc(),
        "GraduationTargetUnreachable"
      );
    });

    /**
     * The reserve is snapshotted per curve, so it must at least pay the rent of the
     * accounts cp-swap opens at graduation: the program reads that from the chain's
     * rent (cp_swap_rent), and the caller pays any opening fee the reserve cannot.
     */
    it("rejects a migration reserve below cp-swap's rent floor", async () => {
      await expectAnchorError(
        program.methods
          .updateGlobal(null, GRAD_TARGET, null, null, null, new BN(1_000), null, null, null, null, null, null)
          .accountsPartial({ global: globalPda(program.programId), authority: deployer.publicKey })
          .rpc(),
        "MigrationReserveTooLow"
      );
    });

    /**
     * LCH-11: the reserve is buyers' money and what graduation does not spend goes to
     * the venue, so it has a ceiling, 0.5 SOL: this suite's own reserve, accepted at
     * initialize_global, sits on it. One lamport over is refused with the target still
     * continuous, so only the ceiling can be what refuses it.
     */
    it("rejects a migration reserve above its ceiling", async () => {
      await expectAnchorError(
        program.methods
          .updateGlobal(null, GRAD_TARGET, null, null, null, new BN(500_000_001), null, null, null, null, null, null)
          .accountsPartial({ global: globalPda(program.programId), authority: deployer.publicKey })
          .rpc(),
        "MigrationReserveTooHigh"
      );
    });

    /** POSITIVE CONTROL — a pair that fits is accepted, and BOTH fields land. */
    it("accepts a pair under the ceiling and stores both", async () => {
      // Continuity pair for V_SOL=30 with a 0.25 SOL reserve: a smaller reserve
      // raises the target, because the reserve is raised from traders too.
      const target = new BN(11_621_942_308);
      const reserve = new BN(LAMPORTS_PER_SOL).div(new BN(4));
      await program.methods
        .updateGlobal(null, target, null, null, null, reserve, null, null, null, null, null, null)
        .accountsPartial({ global: globalPda(program.programId), authority: deployer.publicKey })
        .rpc();
      const g: any = await (program.account as any).globalConfig.fetch(
        globalPda(program.programId)
      );
      assert.equal(g.graduationTargetLamports.toString(), target.toString());
      assert.equal(g.migrationReserveLamports.toString(), reserve.toString());

      // Restore for the tests that follow.
      await program.methods
        .updateGlobal(null, GRAD_TARGET, null, null, null, MIGRATION_RESERVE, null, null, null, null, null, null)
        .accountsPartial({ global: globalPda(program.programId), authority: deployer.publicKey })
        .rpc();
    });
  });

  // ─── HIGH: a launch must not GAP at listing ────────────────────────────────

  describe("graduation price continuity", () => {
    /**
     * The curve prices on virtual+real reserves; the pool is seeded with real
     * reserves ONLY. Those two prices agree at exactly one target, and away from it
     * the token gaps the instant it lists.
     *
     * This is not hypothetical: the rehearsal shipped 30 virtual SOL against a 2 SOL
     * target, which opens the pool at 14% of the curve's final price — a ~7x drop,
     * nothing stolen, no instruction at fault, and indistinguishable from a rug to
     * everyone holding it.
     */
    it("rejects a target that would list far from the curve's final price", async () => {
      // 10 SOL sits comfortably under the ~27.96 SOL reachability ceiling, so that
      // check passes and ONLY the continuity band can reject this. Ratio ~8196 bps.
      const gapping = new BN(10).mul(new BN(LAMPORTS_PER_SOL));
      await expectAnchorError(
        program.methods
          .updateGlobal(null, gapping, null, null, null, null, null, null, null, null, null, null)
          .accountsPartial({ global: globalPda(program.programId), authority: deployer.publicKey })
          .rpc(),
        "GraduationPriceGap"
      );
    });

    /** POSITIVE CONTROL — the continuity target for these reserves is accepted. */
    it("accepts the continuity target", async () => {
      await program.methods
        .updateGlobal(null, GRAD_TARGET, null, null, null, MIGRATION_RESERVE, null, null, null, null, null, null)
        .accountsPartial({ global: globalPda(program.programId), authority: deployer.publicKey })
        .rpc();
      const g: any = await (program.account as any).globalConfig.fetch(
        globalPda(program.programId)
      );
      assert.equal(g.graduationTargetLamports.toString(), GRAD_TARGET.toString());
    });

    /**
     * The escape hatch that makes the band non-restrictive, and the reason
     * `initial_virtual_sol` is settable at all: the continuity target is
     * proportional to virtual SOL, so ANY target stays reachable by scaling the
     * opening book with it. Without this the target could never be changed once set,
     * because every other value would gap.
     */
    it("accepts a retuned pair — a different target with virtual SOL scaled to match", async () => {
      const target = new BN(6).mul(new BN(LAMPORTS_PER_SOL));
      const vsol = new BN(15_784_562_498); // continuity partner for 6 SOL + 0.5 reserve
      await program.methods
        .updateGlobal(null, target, null, null, null, MIGRATION_RESERVE, null, null, vsol, null, null, null)
        .accountsPartial({ global: globalPda(program.programId), authority: deployer.publicKey })
        .rpc();
      const g: any = await (program.account as any).globalConfig.fetch(
        globalPda(program.programId)
      );
      assert.equal(g.graduationTargetLamports.toString(), target.toString());
      assert.equal(g.initialVirtualSol.toString(), vsol.toString());

      // Restore the suite's baseline for anything that follows.
      await program.methods
        .updateGlobal(null, GRAD_TARGET, null, null, null, MIGRATION_RESERVE, null, null, V_SOL, null, null, null)
        .accountsPartial({ global: globalPda(program.programId), authority: deployer.publicKey })
        .rpc();
    });
  });

  // ─── MEDIUM: pause semantics ───────────────────────────────────────────────

  describe("pause blocks buys but never sells", () => {
    /**
     * state.rs documents pause as halting buys and graduation while leaving sells
     * open, so a halt can never trap holders. Before the fix `graduate` could not
     * honour it at all — its Accounts context did not even carry `global`.
     */
    it("blocks create_launch while paused, and allows it again when unpaused", async () => {
      const globalKey = globalPda(program.programId);
      await program.methods
        .updateGlobal(null, null, true, null, null, null, null, null, null, null, null, null)
        .accountsPartial({ global: globalKey, authority: deployer.publicKey })
        .rpc();

      const creator = Keypair.generate();
      await fund(provider, creator.publicKey, 5);
      const mint = await makeMint(provider, creator, null);

      await expectAnchorError(
        program.methods
          .createLaunch()
          .accountsPartial(launchAccounts(creator.publicKey, mint))
          .signers([creator])
          .rpc(),
        "Paused"
      );
      // `Paused` fires in the handler, AFTER Anchor has created the curve, the vault
      // and the treasury ATA. The whole transaction rolls back, so none may remain.
      assert.isNull(
        await provider.connection.getAccountInfo(treasuryAta(mint, feeRecipient)),
        "a refused create must not leave the treasury ATA behind"
      );
      assert.isNull(await provider.connection.getAccountInfo(curvePda(program.programId, mint)));

      // POSITIVE CONTROL: unpause and the identical call goes through.
      await program.methods
        .updateGlobal(null, null, false, null, null, null, null, null, null, null, null, null)
        .accountsPartial({ global: globalKey, authority: deployer.publicKey })
        .rpc();

      await program.methods
        .createLaunch()
        .accountsPartial(launchAccounts(creator.publicKey, mint))
        .signers([creator])
        .rpc();
    });
  });

  // ─── The creator/protocol fee split ────────────────────────────────────────

  describe("the trade fee splits creator/protocol", () => {
    /**
     * The volume-magnet invariant from the 2026-08-02 economics synthesis: the
     * creator earns their share of the fee on every trade, instantly and
     * non-custodially. Exercised with a creator who is NEITHER the trader NOR
     * the fee recipient, so each balance delta isolates exactly one leg.
     * Pre-split code sent the WHOLE fee to the protocol, so the exact-amount
     * assertions below fail on it — the mutation check.
     */
    const creator = Keypair.generate();
    let mint: PublicKey;
    let traderAta: PublicKey;

    const lamports = async (k: PublicKey) =>
      (await provider.connection.getAccountInfo(k))?.lamports ?? 0;

    const tradeAccounts = () => ({
      trader: deployer.publicKey,
      global: globalPda(program.programId),
      feeRecipient,
      creator: creator.publicKey,
      mint,
      curve: curvePda(program.programId, mint),
      curveVault: vaultPda(program.programId, mint),
      traderTokenAccount: traderAta,
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    });

    it("pays the creator exactly half the fee on a buy, and the protocol the rest", async () => {
      await fund(provider, creator.publicKey, 5);
      mint = await makeMint(provider, creator, null);
      await program.methods
        .createLaunch()
        .accountsPartial(launchAccounts(creator.publicKey, mint))
        .signers([creator])
        .rpc();
      traderAta = await createAssociatedTokenAccount(
        provider.connection,
        deployer,
        mint,
        deployer.publicKey
      );
      // Past the opening minute, so the fee is the plain 1% (tegridy-launch-opening.test.ts).
      await waitForChainTime(provider.connection, (await curveCreatedAt(provider.connection, curvePda(program.programId, mint)))! + 60n);

      const creatorBefore = await lamports(creator.publicKey);
      const protocolBefore = await lamports(feeRecipient);

      // A 1 SOL buy at the 1% fee charges exactly 10,000,000 lamports. Both legs
      // are DERIVED from the share constant, not typed in, so re-tuning the share
      // cannot leave a stale literal asserting the old economics.
      const buyFee = LAMPORTS_PER_SOL * (TRADE_FEE_BPS.toNumber() / 10_000);
      const expectCreator = Math.floor((buyFee * CREATOR_FEE_SHARE_BPS.toNumber()) / 10_000);
      const expectProtocol = buyFee - expectCreator;
      await program.methods
        .buy(new BN(LAMPORTS_PER_SOL), new BN(0))
        .accountsPartial(tradeAccounts())
        .rpc();

      assert.equal(
        (await lamports(creator.publicKey)) - creatorBefore,
        expectCreator,
        `creator must receive ${CREATOR_FEE_SHARE_BPS.toNumber() / 100}% of the buy fee`
      );
      assert.equal(
        (await lamports(feeRecipient)) - protocolBefore,
        expectProtocol,
        "protocol must receive exactly the remainder"
      );
    });

    it("splits the sell fee the same way, remainder to the protocol", async () => {
      const held = BigInt(
        (await provider.connection.getTokenAccountBalance(traderAta)).value.amount
      );
      assert.isTrue(held > 0n, "precondition: the buy delivered tokens to sell");

      const creatorBefore = await lamports(creator.publicKey);
      const protocolBefore = await lamports(feeRecipient);

      await program.methods
        .sell(new BN((held / 2n).toString()), new BN(0))
        .accountsPartial(tradeAccounts())
        .rpc();

      const creatorDelta = (await lamports(creator.publicKey)) - creatorBefore;
      const protocolDelta = (await lamports(feeRecipient)) - protocolBefore;
      assert.isAbove(creatorDelta, 0, "creator must earn on sells too");
      // Pin the RATIO, not an amount: the sell size (and so the fee) depends on
      // curve state, but the split of whatever fee was charged must be exact, with
      // the creator rounding DOWN and the protocol keeping the remainder.
      const sellFee = creatorDelta + protocolDelta;
      assert.equal(
        creatorDelta,
        Math.floor((sellFee * CREATOR_FEE_SHARE_BPS.toNumber()) / 10_000),
        "sell fee must split at exactly the configured share, creator rounding down"
      );
    });

    it("rejects a substituted creator account", async () => {
      // POSITIVE CONTROL is the successful buy above with identical scaffolding.
      await expectAnchorError(
        program.methods
          .buy(new BN(1_000_000), new BN(0))
          .accountsPartial({ ...tradeAccounts(), creator: Keypair.generate().publicKey })
          .rpc(),
        "CreatorMismatch"
      );
    });
  });

  // ─── The creator wallet must never be able to block trading ────────────────

  describe("a drained creator wallet cannot brick the curve", () => {
    /**
     * The HIGH finding from the 2026-08-02 adversarial review of the split.
     *
     * Crediting a 0-lamport creator wallet less than the rent-exempt minimum
     * (890,880 lamports for a 0-byte account) moves it into the rent-paying
     * band, which the runtime rejects at end-of-instruction — failing the WHOLE
     * trade. At a 1% fee and a 50% share that is every trade under ~0.178 SOL,
     * INCLUDING sells, which design note 2 promises can never be blocked. It was
     * also profitable and repeatable: anyone could unbrick by donating the
     * minimum, and the creator could pocket it and re-drain.
     *
     * The fix folds an undeliverable creator credit into the protocol leg. This
     * test drains the creator to EXACTLY zero and asserts small trades still
     * work both ways, with the protocol receiving the whole fee.
     */
    const creator = Keypair.generate();
    let mint: PublicKey;
    let traderAta: PublicKey;

    const lamports = async (k: PublicKey) =>
      (await provider.connection.getAccountInfo(k))?.lamports ?? 0;

    const tradeAccounts = () => ({
      trader: deployer.publicKey,
      global: globalPda(program.programId),
      feeRecipient,
      creator: creator.publicKey,
      mint,
      curve: curvePda(program.programId, mint),
      curveVault: vaultPda(program.programId, mint),
      traderTokenAccount: traderAta,
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    });

    before(async () => {
      await fund(provider, creator.publicKey, 5);
      mint = await makeMint(provider, creator, null);
      await program.methods
        .createLaunch()
        .accountsPartial(launchAccounts(creator.publicKey, mint))
        .signers([creator])
        .rpc();
      traderAta = await createAssociatedTokenAccount(
        provider.connection,
        deployer,
        mint,
        deployer.publicKey
      );

      // Drain the creator to EXACTLY zero, paying the tx fee from another
      // wallet — 0 is the Uninitialized rent state and an allowed transition,
      // which is what makes this attack available at all.
      const balance = await lamports(creator.publicKey);
      const drain = new Transaction().add(
        SystemProgram.transfer({
          fromPubkey: creator.publicKey,
          toPubkey: deployer.publicKey,
          lamports: balance,
        })
      );
      drain.feePayer = deployer.publicKey;
      await provider.sendAndConfirm!(drain, [creator]);
      assert.equal(await lamports(creator.publicKey), 0, "creator must be at exactly 0");
      // Past the opening minute: at its 50% a 0.01 SOL buy's creator leg is out of the band.
      await waitForChainTime(provider.connection, (await curveCreatedAt(provider.connection, curvePda(program.programId, mint)))! + 60n);
    });

    it("still fills a small BUY, folding the creator's share to the protocol", async () => {
      const protocolBefore = await lamports(feeRecipient);
      // 0.01 SOL: the creator leg would be 50,000 lamports — deep inside the
      // forbidden band, so pre-fix code reverts this whole transaction.
      await program.methods
        .buy(new BN(10_000_000), new BN(0))
        .accountsPartial(tradeAccounts())
        .rpc();

      assert.equal(await lamports(creator.publicKey), 0, "creator must stay at 0 — nothing delivered");
      assert.equal(
        (await lamports(feeRecipient)) - protocolBefore,
        100_000,
        "the protocol must absorb the whole fee when the creator cannot be paid"
      );
    });

    it("still fills a small SELL — the holders' exit stays open", async () => {
      const held = BigInt(
        (await provider.connection.getTokenAccountBalance(traderAta)).value.amount
      );
      assert.isTrue(held > 0n, "precondition: the buy delivered tokens");
      const protocolBefore = await lamports(feeRecipient);

      await program.methods
        .sell(new BN((held / 2n).toString()), new BN(0))
        .accountsPartial(tradeAccounts())
        .rpc();

      assert.equal(await lamports(creator.publicKey), 0, "creator must stay at 0");
      assert.isAbove(
        (await lamports(feeRecipient)) - protocolBefore,
        0,
        "the protocol absorbs the sell fee too"
      );
    });

    it("pays the creator again once their wallet is rent-exempt — self-healing", async () => {
      // POSITIVE CONTROL for the fold: it must be a deliverability check, not a
      // permanent forfeiture of that creator's stream.
      await fund(provider, creator.publicKey, 1);
      const creatorBefore = await lamports(creator.publicKey);

      await program.methods
        .buy(new BN(10_000_000), new BN(0))
        .accountsPartial(tradeAccounts())
        .rpc();

      // 0.01 SOL at the 1% fee = 100,000 lamports of fee; the creator's leg is
      // derived from the share so re-tuning it cannot strand a literal here.
      const fee = 10_000_000 * (TRADE_FEE_BPS.toNumber() / 10_000);
      assert.equal(
        (await lamports(creator.publicKey)) - creatorBefore,
        Math.floor((fee * CREATOR_FEE_SHARE_BPS.toNumber()) / 10_000),
        "a funded creator must receive their configured share again"
      );
    });
  });

  // ─── LCH-13: a sell that would leave the seller under its rent floor ───────

  describe("a seller whose wallet would end under its rent floor", () => {
    /**
     * Crediting a wallet at 0 lamports with less than its rent floor fails the whole
     * sell at the runtime's rent check, with an error that names nothing. The program
     * refuses it first, by name. The wallet's fees are paid by the deployer.
     */
    it("is refused with SellerBelowRent, and sells once the wallet is funded", async () => {
      const creator = Keypair.generate();
      await fund(provider, creator.publicKey, 5);
      const mint = await makeMint(provider, creator, null);
      await program.methods
        .createLaunch()
        .accountsPartial(launchAccounts(creator.publicKey, mint))
        .signers([creator])
        .rpc();
      const seller = Keypair.generate();
      await fund(provider, seller.publicKey, 1);
      const sellerAta = await createAssociatedTokenAccount(provider.connection, deployer, mint, seller.publicKey);
      const trade = {
        trader: seller.publicKey,
        global: globalPda(program.programId),
        feeRecipient,
        creator: creator.publicKey,
        mint,
        curve: curvePda(program.programId, mint),
        curveVault: vaultPda(program.programId, mint),
        traderTokenAccount: sellerAta,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      };
      await program.methods.buy(new BN(10_000_000), new BN(0)).accountsPartial(trade).signers([seller]).rpc();
      const drain = new Transaction().add(
        SystemProgram.transfer({
          fromPubkey: seller.publicKey,
          toPubkey: deployer.publicKey,
          lamports: await provider.connection.getBalance(seller.publicKey),
        })
      );
      drain.feePayer = deployer.publicKey;
      await provider.sendAndConfirm!(drain, [seller]);
      assert.equal(await provider.connection.getBalance(seller.publicKey), 0, "precondition: an empty wallet");

      // A hundredth of the coins sells for about 99,000 lamports, under the 0-byte floor.
      const held = BigInt((await provider.connection.getTokenAccountBalance(sellerAta)).value.amount);
      const sell = () =>
        program.methods.sell(new BN((held / 100n).toString()), new BN(0)).accountsPartial(trade).signers([seller]).rpc();
      await expectAnchorError(sell(), "SellerBelowRent");

      // POSITIVE CONTROL: the same sell, once the wallet holds its rent floor.
      await fund(provider, seller.publicKey, 1);
      await sell();
    });
  });

  // ─── XCH-14: the trade fee's ceiling is the pools' 4% ──────────────────────

  describe("the trade fee ceiling is the pools' 4%", () => {
    const setFee = (bps: number) =>
      program.methods
        .updateGlobal(new BN(bps), null, null, null, null, null, null, null, null, null, null, null)
        .accountsPartial({ global: globalPda(program.programId), authority: deployer.publicKey })
        .rpc();

    it("refuses 401 bps and stores 400", async () => {
      await expectAnchorError(setFee(401), "FeeTooHigh");
      await setFee(400);
      const g: any = await (program.account as any).globalConfig.fetch(globalPda(program.programId));
      assert.equal(g.tradeFeeBps.toString(), "400", "the pools' own ceiling is accepted");
      await setFee(TRADE_FEE_BPS.toNumber());
    });
  });

  // ─── The creator-share setter ──────────────────────────────────────────────

  describe("creator_fee_share_bps is settable and bounded", () => {
    /**
     * Every other updateGlobal call in this suite passes null in the 10th slot,
     * so without this the setter and its bound would have zero runtime coverage
     * — and an arg-order drift between the 9th and 10th parameters would leave
     * the whole suite green while operators silently wrote the share into
     * virtual SOL. Flagged by the 2026-08-02 review.
     */
    it("rejects a share above 100% of the fee", async () => {
      await expectAnchorError(
        program.methods
          .updateGlobal(null, null, null, null, null, null, null, null, null, new BN(10_001), null, null)
          .accountsPartial({ global: globalPda(program.programId), authority: deployer.publicKey })
          .rpc(),
        "InvalidParameter"
      );
    });

    it("stores a legal share, and it lands in the 10th slot not the 9th", async () => {
      await program.methods
        .updateGlobal(null, null, null, null, null, null, null, null, null, new BN(3_000), null, null)
        .accountsPartial({ global: globalPda(program.programId), authority: deployer.publicKey })
        .rpc();

      const g: any = await (program.account as any).globalConfig.fetch(globalPda(program.programId));
      assert.equal(g.creatorFeeShareBps.toString(), "3000", "the share must persist");
      assert.equal(
        g.initialVirtualSol.toString(),
        V_SOL.toString(),
        "virtual SOL must be untouched — catches an arg-position swap"
      );

      // Restore the suite default for anything ordered after this.
      await program.methods
        .updateGlobal(null, null, null, null, null, null, null, null, null, CREATOR_FEE_SHARE_BPS, null, null)
        .accountsPartial({ global: globalPda(program.programId), authority: deployer.publicKey })
        .rpc();
    });
  });

  // ─── The platform reserve: carved AND paid at launch ──────────────────────

  describe("the platform reserve is paid to the treasury when the launch is created", () => {
    /**
     * 3.69% of every launch's supply goes to the platform treasury — the ATA of the
     * config's fee_recipient — INSIDE create_launch (owner decision 2026-09-26, the
     * same on every chain). It is never in `real_token_reserves`, so the curve can
     * never sell it, and a launch that never graduates has still paid it.
     *
     * Mutation check: the escrow design this replaced (reserve held in the vault
     * until a separate release after graduation) fails the first test — after
     * create the treasury ATA does not exist and the vault holds the whole supply.
     */
    const creator = Keypair.generate();
    let mint: PublicKey;

    const lamports = async (k: PublicKey) =>
      (await provider.connection.getAccountInfo(k))?.lamports ?? 0;
    const fetchCurve = async (m: PublicKey): Promise<any> =>
      (program.account as any).bondingCurve.fetch(curvePda(program.programId, m));
    const tokenBalance = async (account: PublicKey): Promise<string> =>
      (await provider.connection.getTokenAccountBalance(account)).value.amount;
    const vaultBalance = (m: PublicKey) => tokenBalance(vaultPda(program.programId, m));
    /** Rent-exempt minimum on THIS validator. Never hard-code it: a default local
     *  validator charges more per byte than mainnet or devnet. */
    const rent = (bytes: number) => provider.connection.getMinimumBalanceForRentExemption(bytes);
    const launchFor = async (who: Keypair, m: PublicKey, overrides: Record<string, PublicKey> = {}) =>
      program.methods
        .createLaunch()
        .accountsPartial({ ...launchAccounts(who.publicKey, m), ...overrides })
        .signers([who])
        .rpc();
    const freshCreator = async (): Promise<[Keypair, PublicKey]> => {
      const who = Keypair.generate();
      await fund(provider, who.publicKey, 5);
      return [who, await makeMint(provider, who, null)];
    };
    const setReserveBps = (bps: BN) =>
      program.methods
        .updateGlobal(null, null, null, null, null, null, null, null, null, null, bps, null)
        .accountsPartial({ global: globalPda(program.programId), authority: deployer.publicKey })
        .rpc();
    const setFeeRecipient = (k: PublicKey) =>
      program.methods
        .updateGlobal(null, null, null, null, k, null, null, null, null, null, null, null)
        .accountsPartial({ global: globalPda(program.programId), authority: deployer.publicKey })
        .remainingAccounts([{ pubkey: k, isSigner: false, isWritable: false }])
        .rpc();

    it("pays exactly the reserve to the treasury ATA at create, and the creator pays its rent", async () => {
      await fund(provider, creator.publicKey, 5);
      mint = await makeMint(provider, creator, null);
      const treasury = treasuryAta(mint, feeRecipient);
      assert.isNull(
        await provider.connection.getAccountInfo(treasury),
        "precondition: the treasury has no token account for this mint yet"
      );
      const creatorBefore = await lamports(creator.publicKey);

      await launchFor(creator, mint);

      assert.equal(
        await tokenBalance(treasury),
        CARVE.toString(),
        "the treasury must hold exactly the reserve right after create"
      );
      assert.equal(
        await vaultBalance(mint),
        CURVE_SUPPLY.toString(),
        "the vault must hold only what the curve may sell"
      );
      const c = await fetchCurve(mint);
      assert.equal(c.realTokenReserves.toString(), CURVE_SUPPLY.toString());
      assert.equal(c.platformReserveTokens.toString(), CARVE.toString(), "the carve is 3.69%");
      assert.isTrue(c.platformReserveReleased, "paid at create, so the flag is set from creation");

      // The account is the treasury's, for this mint.
      const ata = ((await provider.connection.getParsedAccountInfo(treasury)).value?.data as any)
        ?.parsed?.info;
      assert.equal(ata?.owner, feeRecipient.toBase58(), "the reserve account belongs to the treasury");
      assert.equal(ata?.mint, mint.toBase58());
      // Every token minted, and no way to mint more.
      const m = ((await provider.connection.getParsedAccountInfo(mint)).value?.data as any)?.parsed
        ?.info;
      assert.equal(m?.supply, SUPPLY.toString(), "the whole supply is minted, and only once");
      assert.isNull(m?.mintAuthority, "mint authority must be revoked");

      // The creator paid the rent of all three accounts create_launch opens — the
      // curve (187 bytes), its vault and the treasury ATA (165 each) — and nothing
      // else: the provider wallet pays the transaction fee here.
      const expected = (await rent(187)) + 2 * (await rent(165));
      assert.equal(
        creatorBefore - (await lamports(creator.publicKey)),
        expected,
        "the creator pays the treasury ATA's rent along with the curve's and the vault's"
      );
      assert.equal(await lamports(treasury), await rent(165), "the treasury ATA holds exactly its rent");
    });

    it("keeps the vault equal to the sellable reserves on trades, and never touches the treasury's tokens", async () => {
      const traderAta = await createAssociatedTokenAccount(
        provider.connection,
        deployer,
        mint,
        deployer.publicKey
      );
      const trade = {
        trader: deployer.publicKey,
        global: globalPda(program.programId),
        feeRecipient,
        creator: creator.publicKey,
        mint,
        curve: curvePda(program.programId, mint),
        curveVault: vaultPda(program.programId, mint),
        traderTokenAccount: traderAta,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      };
      await program.methods.buy(new BN(LAMPORTS_PER_SOL), new BN(0)).accountsPartial(trade).rpc();
      const held = BigInt(
        (await provider.connection.getTokenAccountBalance(traderAta)).value.amount
      );
      await program.methods
        .sell(new BN((held / 3n).toString()), new BN(0))
        .accountsPartial(trade)
        .rpc();

      const c = await fetchCurve(mint);
      assert.isTrue(c.realTokenReserves.lt(CURVE_SUPPLY), "precondition: tokens were sold");
      assert.equal(
        await vaultBalance(mint),
        c.realTokenReserves.toString(),
        "the vault must hold exactly the sellable reserves"
      );
      assert.equal(
        await tokenBalance(treasuryAta(mint, feeRecipient)),
        CARVE.toString(),
        "trades must never move the treasury's reserve"
      );
    });

    it("refuses a fee_recipient that is not the config's, and creates nothing", async () => {
      const [who, m] = await freshCreator();
      const stranger = Keypair.generate().publicKey;
      await expectAnchorError(
        launchFor(who, m, { feeRecipient: stranger, treasuryToken: treasuryAta(m, stranger) }),
        "Unauthorized"
      );
      for (const k of [curvePda(program.programId, m), treasuryAta(m, stranger), treasuryAta(m, feeRecipient)]) {
        assert.isNull(await provider.connection.getAccountInfo(k), "a refused create must leave nothing behind");
      }

      // POSITIVE CONTROL: the same creator and mint, with the config's recipient.
      await launchFor(who, m);
      assert.equal(await tokenBalance(treasuryAta(m, feeRecipient)), CARVE.toString());
    });

    it("refuses a treasury token account that is not the treasury's ATA", async () => {
      const [who, m] = await freshCreator();

      // The creator's own token account: right mint, wrong owner.
      const own = await createAssociatedTokenAccount(provider.connection, who, m, who.publicKey);
      await expectAnchorError(launchFor(who, m, { treasuryToken: own }), "ConstraintTokenOwner");

      // Subtler: a token account the treasury DOES own, for this mint, at an address
      // that is not its ATA. Only the associated-address check stops it.
      const stray = await createAccount(provider.connection, who, m, feeRecipient, Keypair.generate());
      await expectAnchorError(
        launchFor(who, m, { treasuryToken: stray }),
        "AccountNotAssociatedTokenAccount"
      );
      assert.isNull(await provider.connection.getAccountInfo(curvePda(program.programId, m)));

      // POSITIVE CONTROL: the real ATA succeeds, and neither decoy receives anything.
      await launchFor(who, m);
      assert.equal(await tokenBalance(treasuryAta(m, feeRecipient)), CARVE.toString());
      assert.equal(await tokenBalance(own), "0");
      assert.equal(await tokenBalance(stray), "0");
    });

    it("is not blocked by a treasury ATA a stranger created first", async () => {
      // DENIAL-OF-SERVICE NEGATIVE CONTROL: the mint exists before create_launch, so
      // the treasury ATA's address is public and anyone can create it first. That
      // must neither block the launch nor change where the reserve goes.
      const [who, m] = await freshCreator();
      const stranger = Keypair.generate();
      await fund(provider, stranger.publicKey, 1);
      await createAssociatedTokenAccount(provider.connection, stranger, m, feeRecipient);
      const treasury = treasuryAta(m, feeRecipient);
      assert.equal(await tokenBalance(treasury), "0", "precondition: pre-created and empty");

      const before = await lamports(who.publicKey);
      await launchFor(who, m);
      assert.equal(await tokenBalance(treasury), CARVE.toString());
      assert.equal(
        before - (await lamports(who.publicKey)),
        (await rent(187)) + (await rent(165)),
        "with the ATA already there, the creator pays only the curve and the vault"
      );
    });

    it("re-runs the economics check when ONLY the reserve changes", async () => {
      // 1,000 bps is within the cap, and nothing else changes, so only the
      // continuity re-check can reject it: virtual tokens are tuned for 369, and at
      // 1,000 the curve supply shrinks enough to list the pool ~9.4% above the
      // curve's final price (10,943 bps). Skipping the re-check on a reserve-only
      // update would store it silently.
      await expectAnchorError(setReserveBps(new BN(1_000)), "GraduationPriceGap");
      const g: any = await (program.account as any).globalConfig.fetch(globalPda(program.programId));
      assert.equal(g.platformReserveBps.toString(), PLATFORM_RESERVE_BPS.toString());
    });

    it("rejects a reserve above the 10% cap on update too", async () => {
      await expectAnchorError(setReserveBps(new BN(1_001)), "InvalidParameter");
    });

    it("applies a reserve change to future launches only", async () => {
      // POSITIVE CONTROL for the gap test: 400 bps lists at ~10,041, inside the band.
      await setReserveBps(new BN(400));
      const g: any = await (program.account as any).globalConfig.fetch(globalPda(program.programId));
      assert.equal(g.platformReserveBps.toString(), "400");

      // The launch made at 369 keeps its snapshot, and the treasury keeps what it was paid...
      assert.equal(
        (await fetchCurve(mint)).platformReserveTokens.toString(),
        CARVE.toString(),
        "a live launch's reserve must never move"
      );
      assert.equal(await tokenBalance(treasuryAta(mint, feeRecipient)), CARVE.toString());
      // ...and a new one carves, and pays, at 400.
      const [later, laterMint] = await freshCreator();
      await launchFor(later, laterMint);
      const carve400 = SUPPLY.muln(400).divn(10_000);
      const c = await fetchCurve(laterMint);
      assert.equal(c.platformReserveTokens.toString(), carve400.toString());
      assert.equal(c.realTokenReserves.toString(), SUPPLY.sub(carve400).toString());
      assert.equal(await tokenBalance(treasuryAta(laterMint, feeRecipient)), carve400.toString());
      assert.equal(await vaultBalance(laterMint), SUPPLY.sub(carve400).toString());

      // Restore the suite default.
      await setReserveBps(PLATFORM_RESERVE_BPS);
    });

    it("pays a ROTATED fee_recipient on later launches, and refuses the old one", async () => {
      // The recipient is read at create time: rotating it changes where FUTURE
      // launches pay, and nothing already paid moves. A new recipient must be funded.
      const rotated = Keypair.generate().publicKey;
      await fund(provider, rotated, 1);
      await setFeeRecipient(rotated);
      try {
        const [who, m] = await freshCreator();
        // The old recipient is no longer the config's, so a creator cannot name it.
        await expectAnchorError(launchFor(who, m), "Unauthorized");
        await launchFor(who, m, { feeRecipient: rotated, treasuryToken: treasuryAta(m, rotated) });
        assert.equal(
          await tokenBalance(treasuryAta(m, rotated)),
          CARVE.toString(),
          "create must open the rotated treasury's ATA and pay the reserve into it"
        );
        assert.isNull(await provider.connection.getAccountInfo(treasuryAta(m, feeRecipient)));
        assert.equal(
          await tokenBalance(treasuryAta(mint, feeRecipient)),
          CARVE.toString(),
          "an earlier launch's reserve stays where it was paid"
        );
      } finally {
        await setFeeRecipient(feeRecipient);
      }
    });
  });

  // ─── LCH-04: update_global cannot lose the admin key or the fee stream ──────
  //
  // Last in the file: on a build without these checks each refusal below is a write
  // that sticks, and nothing after it should depend on it.
  describe("update_global refuses an address that would lose control or fees", () => {
    const update = (args: Record<string, unknown>, extra: PublicKey[] = []) => {
      const a = { authority: null, recipient: null, tier: null, ...args } as any;
      return program.methods
        .updateGlobal(null, null, null, a.authority, a.recipient, null, null, a.tier, null, null, null, null)
        .accountsPartial({ global: globalPda(program.programId), authority: deployer.publicKey })
        .remainingAccounts(extra.map((pubkey) => ({ pubkey, isSigner: false, isWritable: false })))
        .rpc();
    };

    it("never moves the admin key, even to itself", async () => {
      await expectAnchorError(update({ authority: deployer.publicKey }), "AdminMovesOnlyByUpgrade");
    });

    it("takes only a funded wallet as the fee recipient", async () => {
      const empty = Keypair.generate().publicKey;
      await expectAnchorError(update({ recipient: empty }, [empty]), "NotAFundedWallet");
      // The settings account: rent-exempt, but a program's account with data.
      const settings = globalPda(program.programId);
      await expectAnchorError(update({ recipient: settings }, [settings]), "NotAFundedWallet");
      const wallet = Keypair.generate().publicKey;
      await fund(provider, wallet, 1);
      await expectAnchorError(update({ recipient: wallet }), "NotAFundedWallet");
      // POSITIVE CONTROL: the same funded wallet, passed.
      await update({ recipient: wallet }, [wallet]);
      const g: any = await (program.account as any).globalConfig.fetch(settings);
      assert.equal(g.feeRecipient.toBase58(), wallet.toBase58());
      await update({ recipient: feeRecipient }, [feeRecipient]);
    });

    it("takes only a fee tier of the pool program as the tier", async () => {
      // No cp-swap runs here, so nothing can be a tier; the rehearsal holds the
      // positive control, a real tier accepted.
      const stranger = Keypair.generate().publicKey;
      await expectAnchorError(update({ tier: stranger }, [stranger]), "NotAFeeTier");
      await expectAnchorError(update({ tier: stranger }), "NotAFeeTier");
    });
  });
});
