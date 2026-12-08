/**
 * FULL LIFECYCLE REHEARSAL — create a launch, buy it to its graduation target,
 * migrate into a Tegridy CP-AMM pool, and prove the LP was burned.
 *
 * ## Why this exists
 *
 * `migrate_to_amm` is the highest-risk instruction in the program: it moves an
 * entire launch's raised balance in one call and CPIs a 20-account instruction.
 * TWO runtime-only defects were already found in it by reading mechanics, both of
 * which `cargo check` accepted without complaint:
 *
 *   1. `create_pool_fee` is charged as a NATIVE SOL transfer from the creator, and
 *      nothing budgeted for it — a curve that raised exactly its target could not
 *      afford to migrate.
 *   2. The SOL leg was wrapped with `system_program::transfer` FROM the curve PDA.
 *      The System program requires a System-owned source; the curve PDA holds this
 *      program's data, so it is owned by us. That would have failed on every
 *      single migration.
 *
 * Both were caught by inspection. Neither would have been caught by type-checking,
 * and there is no reason to believe inspection found the last one. So this file
 * exists to actually RUN the thing.
 *
 * ## What it asserts, and why each matters
 *
 *   - the pool exists and the curve records it       (otherwise nothing can find it)
 *   - `complete` is true                             (curve is closed exactly once)
 *   - **LP total supply is ZERO**                    (the burn — "liquidity
 *                                                     permanently locked" is a
 *                                                     published claim, and a
 *                                                     partial burn makes it false)
 *   - migrating twice fails                          (replay safety)
 *   - buy and sell both fail afterwards              (curve really is closed)
 *   - the 3.69% platform reserve is in the treasury's (the pool gets only the
 *     ATA from create, migration never touches it,    sellable tokens; the reserve
 *     and supply is conserved end to end              is paid when the launch is
 *                                                     created, on every chain)
 */
import * as anchor from "@coral-xyz/anchor";
import { AnchorProvider, BN, Idl, Program } from "@coral-xyz/anchor";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  AuthorityType,
  createAssociatedTokenAccount,
  createAssociatedTokenAccountInstruction,
  createFreezeAccountInstruction,
  createMint,
  createSetAuthorityInstruction,
  createSyncNativeInstruction,
  getAccount,
  getAssociatedTokenAddressSync,
  getMint,
  mintTo,
  NATIVE_MINT,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram,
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
import { curveCreatedAt, feeUp, openingFeeBps, txTime } from "./launch-clock";

// `create_launch` takes NO arguments. It once took a curve mode selecting between
// the constant-product shape and a segmented (Meteora) one; that mode was removed
// before it ever priced a lamport — see GlobalConfig in state.rs. Every economic
// term now comes from the global config, which is gated at config time.

type AnyProgram = Program<Idl>;

const GLOBAL_SEED = Buffer.from("global");
const CURVE_SEED = Buffer.from("curve");
const VAULT_SEED = Buffer.from("vault");
/** Data-less PDA that acts as cp-swap's PAYER — it must be System-owned to pay
 *  rent for the five accounts cp-swap inits. PROGRAM-WIDE: the mint is deliberately
 *  NOT in these seeds, because cp-swap derives its `permission` account from the
 *  payer and a per-mint payer would need an admin ceremony per launch. See
 *  MIGRATION_AUTH_SEED in state.rs. */
const MIGRATION_AUTH_SEED = Buffer.from("migauth");
/** cp-swap's Permission PDA seed. `initialize_with_permission` requires an
 *  already-existing permission account at [PERMISSION_SEED, payer], creatable only
 *  by cp-swap's admin — so `before()` creates one for the migration authority. */
const PERMISSION_SEED = Buffer.from("permission");
/** The pool address is derived from tegridy-launch, NOT from cp-swap's canonical
 *  [POOL_SEED, amm_config, mint0, mint1]. cp-swap's initialize is permissionless,
 *  so the canonical address can be occupied by anyone to brick a graduation; a PDA
 *  of the launch program cannot. See LAUNCH_POOL_SEED in state.rs. */
const LAUNCH_POOL_SEED = Buffer.from("launchpool");
/** The launch's coins are staged at [STAGING_SEED, mint] of the launch program, an account
 *  `migrate_to_amm` creates and closes itself. See STAGING_SEED in state.rs. */
const STAGING_SEED = Buffer.from("staging");

// cp-swap seeds — from programs/cp-swap/src/states/{config,pool}.rs and lib.rs.
const AMM_CONFIG_SEED = Buffer.from("amm_config");
const POOL_SEED = Buffer.from("pool");
const POOL_VAULT_SEED = Buffer.from("pool_vault");
const POOL_LP_MINT_SEED = Buffer.from("pool_lp_mint");
const OBSERVATION_SEED = Buffer.from("observation");
const AUTH_SEED = Buffer.from("vault_and_lp_mint_auth_seed");

/** Deliberately small so the whole curve can be bought out inside a test. */
// Virtual SOL is chosen so the 2 SOL target lists at EXACTLY the curve's final
// price (9999/10000 bps). The target is not a free parameter — see
// curve::continuity_target. 30 SOL here with a 2 SOL target opened the pool at
// 14% of the curve price, a ~7x listing gap, and is now rejected at config time.
const V_SOL = new BN(5_329_495_216);
const SUPPLY = new BN("1000000000000000");
/** The platform reserve: 3.69% of each launch's supply, carved from the curve's
 *  share and paid to the treasury's ATA inside `create_launch`. */
const PLATFORM_RESERVE_BPS = new BN(369);
/** 369 bps of SUPPLY, rounded down. */
const CARVE = SUPPLY.mul(PLATFORM_RESERVE_BPS).div(new BN(10_000));
/** 1.073e15 scaled by the same (1 - 3.69%) as the supply, which keeps the 2 SOL
 *  target at the curve's final price (9999 bps) — the operator retune. */
const V_TOK = new BN("1033406300000000");
const TRADE_FEE_BPS = new BN(100);
/** Creator's share OF THE FEE (bps of the fee, not the trade). 4,800 = exact
 *  parity with the live Meteora partner config's 48 bps (CREATOR_FEE_SPEC.md §1).
 *  A curve that pays creators zero loses every launch to the rails that pay. */
const CREATOR_FEE_SHARE_BPS = new BN(4800);
const GRAD_TARGET = new BN(2).mul(new BN(LAMPORTS_PER_SOL));
/** Must cover cp-swap's create_pool_fee + rent on the five accounts it creates. */
const MIGRATION_RESERVE = new BN(LAMPORTS_PER_SOL).div(new BN(4));
/**
 * Raydium charges 0.15 SOL to create a pool on mainnet, taken as a NATIVE SOL
 * transfer from the `creator` and then `sync_native`d (initialize.rs, gated on
 * `create_pool_fee != 0`).
 *
 * This ran at ZERO here for a long time, which meant the one mainnet cost that
 * `migration_reserve_lamports` exists to cover was never exercised — the reserve
 * could have been undersized and CI would still have been green. Charge it for
 * real, at the mainnet number, so the reserve is actually proven.
 */
const CREATE_POOL_FEE = new BN(15).mul(new BN(LAMPORTS_PER_SOL)).div(new BN(100));

function loadIdlProgram(provider: AnchorProvider, name: string): AnyProgram {
  const idl = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, `../target/idl/${name}.json`), "utf8")
  ) as Idl;
  return new Program(idl, provider) as AnyProgram;
}

const pda = (seeds: Buffer[], programId: PublicKey) =>
  PublicKey.findProgramAddressSync(seeds, programId)[0];

describe("tegridy-launch full migration rehearsal", () => {
  anchor.setProvider(anchor.AnchorProvider.env());
  const provider = anchor.getProvider() as AnchorProvider;
  const wallet = anchor.Wallet.local().payer;

  let launch: AnyProgram;
  let cpSwap: AnyProgram;
  let ammConfig: PublicKey;
  /** Index 1, shaped like mainnet's public tier: the opening fee, a 1% trade fee. */
  let publicConfig: PublicKey;
  let feeReceiver: PublicKey;
  // The config's fee recipient. Also the destination of the unspent migration
  // reserve since 2026-08-08 — see `migrate_to_amm`'s residual sweep.
  let cfgFeeRecipient: PublicKey;

  let launchMint: PublicKey;
  let curve: PublicKey;
  let curveVault: PublicKey;

  /** Every `create_launch` account. The last three pay the platform reserve into
   *  `recipient`'s ATA, which must be the config's current fee_recipient. */
  const launchAccounts = (mint: PublicKey, recipient: PublicKey) => ({
    creator: wallet.publicKey,
    global: pda([GLOBAL_SEED], launch.programId),
    mint,
    curve: pda([CURVE_SEED, mint.toBuffer()], launch.programId),
    curveVault: pda([VAULT_SEED, mint.toBuffer()], launch.programId),
    tokenProgram: TOKEN_PROGRAM_ID,
    systemProgram: SystemProgram.programId,
    rent: SYSVAR_RENT_PUBKEY,
    feeRecipient: recipient,
    treasuryToken: getAssociatedTokenAddressSync(mint, recipient, true),
    associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
  });
  const tokenBalance = async (account: PublicKey): Promise<bigint> =>
    BigInt((await provider.connection.getTokenAccountBalance(account)).value.amount);
  const lamportsOf = async (k: PublicKey): Promise<number> =>
    (await provider.connection.getAccountInfo(k))?.lamports ?? 0;
  /** A new wallet holding `sol`; the provider wallet pays every transaction fee. */
  const fundedKeypair = async (sol: number): Promise<Keypair> => {
    const k = Keypair.generate();
    await provider.sendAndConfirm(
      new Transaction().add(
        SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: k.publicKey, lamports: sol * LAMPORTS_PER_SOL })
      ),
      []
    );
    return k;
  };
  /** The wallet trading its own launch of `mint`. */
  const tradeAccountsFor = (mint: PublicKey) => ({
    trader: wallet.publicKey,
    global: pda([GLOBAL_SEED], launch.programId),
    feeRecipient: cfgFeeRecipient,
    creator: wallet.publicKey,
    mint,
    curve: pda([CURVE_SEED, mint.toBuffer()], launch.programId),
    curveVault: pda([VAULT_SEED, mint.toBuffer()], launch.programId),
    traderTokenAccount: getAssociatedTokenAddressSync(mint, wallet.publicKey),
    tokenProgram: TOKEN_PROGRAM_ID,
    systemProgram: SystemProgram.programId,
  });
  /** A new launch by the wallet, bought until it awaits migration. */
  const fullLaunch = async (): Promise<PublicKey> => {
    const mint = await createMint(provider.connection, wallet, wallet.publicKey, null, 9);
    await launch.methods.createLaunch().accountsPartial(launchAccounts(mint, cfgFeeRecipient)).rpc();
    await createAssociatedTokenAccount(provider.connection, wallet, mint, wallet.publicKey);
    for (let i = 0; i < 24; i++) {
      try {
        await launch.methods
          .buy(new BN(LAMPORTS_PER_SOL).div(new BN(2)), new BN(0))
          .accountsPartial(tradeAccountsFor(mint))
          .rpc();
      } catch (e) {
        if (!String(e).includes("AwaitingMigration")) throw e;
        return mint;
      }
    }
    throw new Error("the curve never filled");
  };
  /** Every `migrate_to_amm` account for `mint`; `authToken` is left to the IDL. */
  const migrateAccounts = (mint: PublicKey, payer: PublicKey) => {
    const migAuth = pda([MIGRATION_AUTH_SEED], launch.programId);
    const poolState = pda([LAUNCH_POOL_SEED, mint.toBuffer()], launch.programId);
    const lpMint = pda([POOL_LP_MINT_SEED, poolState.toBuffer()], cpSwap.programId);
    const [m0, m1] =
      Buffer.compare(NATIVE_MINT.toBuffer(), mint.toBuffer()) < 0 ? [NATIVE_MINT, mint] : [mint, NATIVE_MINT];
    return {
      payer,
      global: pda([GLOBAL_SEED], launch.programId),
      feeRecipient: cfgFeeRecipient,
      launchMint: mint,
      curve: pda([CURVE_SEED, mint.toBuffer()], launch.programId),
      curveVault: pda([VAULT_SEED, mint.toBuffer()], launch.programId),
      wsolMint: NATIVE_MINT,
      creator: wallet.publicKey,
      migrationAuthority: migAuth,
      authWsol: getAssociatedTokenAddressSync(NATIVE_MINT, migAuth, true),
      authLp: getAssociatedTokenAddressSync(lpMint, migAuth, true),
      cpSwapProgram: cpSwap.programId,
      ammConfig,
      cpSwapPermission: pda([PERMISSION_SEED, migAuth.toBuffer()], cpSwap.programId),
      ammAuthority: pda([AUTH_SEED], cpSwap.programId),
      poolState,
      lpMint,
      token0Vault: pda([POOL_VAULT_SEED, poolState.toBuffer(), m0.toBuffer()], cpSwap.programId),
      token1Vault: pda([POOL_VAULT_SEED, poolState.toBuffer(), m1.toBuffer()], cpSwap.programId),
      createPoolFee: feeReceiver,
      observationState: pda([OBSERVATION_SEED, poolState.toBuffer()], cpSwap.programId),
      tokenProgram: TOKEN_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    };
  };
  const migrate = (mint: PublicKey, payer: Keypair) =>
    launch.methods
      .migrateToAmm()
      .preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 })])
      .accountsPartial(migrateAccounts(mint, payer.publicKey))
      .signers([payer])
      .rpc();
  /** Rent held for good by the five accounts cp-swap opened for `mint`'s pool. */
  const poolRent = async (mint: PublicKey): Promise<number> => {
    const a = migrateAccounts(mint, wallet.publicKey);
    let sum = 0;
    for (const k of [a.poolState, a.lpMint, a.token0Vault, a.token1Vault, a.observationState]) {
      const info = (await provider.connection.getAccountInfo(k))!;
      sum += await provider.connection.getMinimumBalanceForRentExemption(info.data.length);
    }
    return sum;
  };
  /** Sets the launch tier's pool-opening fee (cp-swap admin: the wallet, in this build). */
  const setTierFee = (lamports: number) =>
    cpSwap.methods
      .updateAmmConfig(5, new BN(lamports))
      .accountsPartial({ owner: wallet.publicKey, ammConfig })
      .rpc();

  before(async () => {
    launch = loadIdlProgram(provider, "tegridy_launch");
    cpSwap = loadIdlProgram(provider, "raydium_cp_swap");

    // cp-swap's create_pool_fee receiver is a HARDCODED address in the fork, and
    // CI patches it to this wallet's WSOL ATA before building. Create it now — the
    // address must exist on-chain or pool creation reverts.
    feeReceiver = getAssociatedTokenAddressSync(NATIVE_MINT, wallet.publicKey);
    try {
      await createAssociatedTokenAccount(provider.connection, wallet, NATIVE_MINT, wallet.publicKey);
    } catch {
      /* already exists — fine */
    }

    // AmmConfig, created by the cp-swap admin (also patched to this wallet in CI).
    const index = 0;
    ammConfig = PublicKey.findProgramAddressSync(
      [AMM_CONFIG_SEED, new BN(index).toArrayLike(Buffer, "be", 2)],
      cpSwap.programId
    )[0];
    await cpSwap.methods
      // (index, trade_fee_rate, protocol_fee_rate, fund_fee_rate, create_pool_fee,
      //  creator_fee_rate) — note the 6th arg, which the fork's own docs omit.
      .createAmmConfig(index, new BN(2500), new BN(120000), new BN(0), CREATE_POOL_FEE, new BN(0))
      .accountsPartial({
        owner: wallet.publicKey,
        ammConfig,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    publicConfig = PublicKey.findProgramAddressSync(
      [AMM_CONFIG_SEED, new BN(1).toArrayLike(Buffer, "be", 2)],
      cpSwap.programId
    )[0];
    await cpSwap.methods
      .createAmmConfig(1, new BN(10000), new BN(160000), new BN(0), CREATE_POOL_FEE, new BN(0))
      .accountsPartial({ owner: wallet.publicKey, ammConfig: publicConfig, systemProgram: SystemProgram.programId })
      .rpc();

    // The one-time cp-swap ADMIN action `migrate_to_amm` now depends on.
    //
    // Migration CPIs `initialize_with_permission` rather than `initialize`, because
    // that is the ONLY cp-swap entry point that sets `enable_creator_fee = true` and
    // the only one that lets `pool_creator` be someone other than the signing payer.
    // Under `initialize`, every pool this program created was permanently
    // creator-fee-less AND had a `pool_creator` no key can ever sign for.
    //
    // The price is this account. Without it graduation fails closed with
    // MigrationPermissionMissing — a NAMED error precisely so an operator does not
    // read it as "the launch program is broken".
    await cpSwap.methods
      .createPermissionPda()
      .accountsPartial({
        owner: wallet.publicKey,
        permissionAuthority: pda([MIGRATION_AUTH_SEED], launch.programId),
        permission: pda(
          [PERMISSION_SEED, pda([MIGRATION_AUTH_SEED], launch.programId).toBuffer()],
          cpSwap.programId
        ),
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    // A second permission holder, the only kind of caller that can still occupy the
    // canonical launch-tier pool (adversarial precondition 2).
    await cpSwap.methods
      .createPermissionPda()
      .accountsPartial({
        owner: wallet.publicKey,
        permissionAuthority: wallet.publicKey,
        permission: pda([PERMISSION_SEED, wallet.publicKey.toBuffer()], cpSwap.programId),
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    await launch.methods
      .initializeGlobal(
        TRADE_FEE_BPS,
        CREATOR_FEE_SHARE_BPS,
        V_SOL,
        V_TOK,
        SUPPLY,
        GRAD_TARGET,
        MIGRATION_RESERVE,
        cpSwap.programId,
        ammConfig,
        PLATFORM_RESERVE_BPS
      )
      .accountsPartial({
        authority: wallet.publicKey,
        feeRecipient: Keypair.generate().publicKey,
        global: pda([GLOBAL_SEED], launch.programId),
        systemProgram: SystemProgram.programId,
      })
      .rpc();
  });

  it("creates a launch, buys it to target, migrates, and BURNS the LP", async () => {
    // ── create ────────────────────────────────────────────────────────────────
    // ADVERSARIAL PRECONDITION 1 (LCH-01): the address graduation used to stage the coins
    // in, the migration authority's associated account for this mint, exists and is frozen
    // before the launch. Graduation must not depend on it.
    launchMint = await createMint(provider.connection, wallet, wallet.publicKey, wallet.publicKey, 9);
    const oldStaging = getAssociatedTokenAddressSync(
      launchMint,
      pda([MIGRATION_AUTH_SEED], launch.programId),
      true
    );
    await provider.sendAndConfirm(
      new Transaction()
        .add(
          createAssociatedTokenAccountInstruction(
            wallet.publicKey,
            oldStaging,
            pda([MIGRATION_AUTH_SEED], launch.programId),
            launchMint
          )
        )
        .add(createFreezeAccountInstruction(oldStaging, launchMint, wallet.publicKey))
        .add(createSetAuthorityInstruction(launchMint, wallet.publicKey, AuthorityType.FreezeAccount, null)),
      []
    );
    assert.isTrue((await getAccount(provider.connection, oldStaging)).isFrozen, "precondition: frozen");
    assert.isNull((await getMint(provider.connection, launchMint)).freezeAuthority, "precondition: no freeze authority");
    curve = pda([CURVE_SEED, launchMint.toBuffer()], launch.programId);
    curveVault = pda([VAULT_SEED, launchMint.toBuffer()], launch.programId);

    // The config's fee_recipient is read BEFORE create: create_launch pays the
    // platform reserve to its ATA and refuses any other recipient.
    const globalKey = pda([GLOBAL_SEED], launch.programId);
    const g: any = await (launch.account as any).globalConfig.fetch(globalKey);
    cfgFeeRecipient = g.feeRecipient;

    await launch.methods.createLaunch().accountsPartial(launchAccounts(launchMint, cfgFeeRecipient)).rpc();

    // The platform reserve is carved AND paid here: the treasury's ATA holds it,
    // and the vault holds only what the curve may sell.
    {
      const c: any = await (launch.account as any).bondingCurve.fetch(curve);
      assert.equal(
        (await provider.connection.getTokenAccountBalance(curveVault)).value.amount,
        SUPPLY.sub(CARVE).toString(),
        "the vault must hold exactly the curve's share"
      );
      assert.equal(
        (await tokenBalance(getAssociatedTokenAddressSync(launchMint, cfgFeeRecipient, true))).toString(),
        CARVE.toString(),
        "the treasury must hold exactly the reserve from create"
      );
      assert.equal(c.realTokenReserves.toString(), SUPPLY.sub(CARVE).toString());
      assert.equal(c.platformReserveTokens.toString(), CARVE.toString());
      assert.isTrue(c.platformReserveReleased, "paid at create");
    }

    // ── buy past the target, so the reserve is funded too ─────────────────────
    const buyerAta = getAssociatedTokenAddressSync(launchMint, wallet.publicKey);
    await createAssociatedTokenAccount(provider.connection, wallet, launchMint, wallet.publicKey);

    // ── exercise `sell` once, while the curve is still open ──────────────────
    // `sell` is the holders' ONLY exit, and it carries the same direct
    // lamport-mutation idiom as migration — safe there only because no CPI follows
    // it. Nothing in this repo had ever executed it successfully, which means a
    // future CPI appended after that mutation would break the exit silently and no
    // test would notice. Cover it here.
    const tradeAccounts = {
      trader: wallet.publicKey,
      global: globalKey,
      feeRecipient: g.feeRecipient,
      // The launch creator (the wallet here) — every trade pays it the creator
      // share of the fee, pinned by `address = curve.creator`.
      creator: wallet.publicKey,
      mint: launchMint,
      curve,
      curveVault,
      traderTokenAccount: buyerAta,
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    };
    const firstBuy = await launch.methods
      .buy(new BN(LAMPORTS_PER_SOL).div(new BN(2)), new BN(0))
      .accountsPartial(tradeAccounts)
      .rpc();
    // The protocol must receive exactly the fee MINUS the creator's share. This buy lands in
    // the opening minute, so the fee is the opening fee at its second (design note 9).
    // Derived from the share constant, not typed in. Pre-split code sent the FULL fee here,
    // so this assertion fails on it (the mutation check).
    {
      const createdAt = (await curveCreatedAt(provider.connection, curve))!;
      const bps = openingFeeBps(BigInt(TRADE_FEE_BPS.toString()), createdAt, await txTime(provider.connection, firstBuy));
      const fee = feeUp(BigInt(LAMPORTS_PER_SOL / 2), bps);
      const creatorLeg = (fee * BigInt(CREATOR_FEE_SHARE_BPS.toString())) / 10_000n;
      assert.equal(
        BigInt((await provider.connection.getAccountInfo(g.feeRecipient))?.lamports ?? 0),
        fee - creatorLeg,
        `protocol fee leg must be the fee (${bps} bps) minus the creator's share`
      );
    }
    const tokensBeforeSell = BigInt(
      (await provider.connection.getTokenAccountBalance(buyerAta)).value.amount
    );
    assert.isTrue(tokensBeforeSell > 0n, "the buy must have delivered tokens to sell");
    const curveLamportsBeforeSell = (await provider.connection.getAccountInfo(curve))!.lamports;
    await launch.methods
      .sell(new BN((tokensBeforeSell / 4n).toString()), new BN(0))
      .accountsPartial(tradeAccounts)
      .rpc();
    assert.isTrue(
      BigInt((await provider.connection.getTokenAccountBalance(buyerAta)).value.amount) <
        tokensBeforeSell,
      "sell must take tokens from the seller"
    );
    assert.isBelow(
      (await provider.connection.getAccountInfo(curve))!.lamports,
      curveLamportsBeforeSell,
      "sell must pay SOL out of the curve"
    );

    // Buy in chunks: a single oversized buy quotes more tokens than the curve holds
    // as REAL reserves (quotes price on virtual+real, pay from real) and is rejected.
    for (let i = 0; i < 24; i++) {
      const c: any = await (launch.account as any).bondingCurve.fetch(curve);
      if (c.realSolReserves.gte(GRAD_TARGET.add(MIGRATION_RESERVE))) break;
      // Once the curve is fully funded (target + reserve) `buy` returns
      // AwaitingMigration — that is the SUCCESS terminator for this loop, not a
      // failure. An earlier program version returned AlreadyComplete here, which
      // made "full" and "graduated" indistinguishable.
      try {
      await launch.methods
        .buy(new BN(LAMPORTS_PER_SOL).div(new BN(2)), new BN(0))
        .accountsPartial({
          trader: wallet.publicKey,
          global: globalKey,
          feeRecipient: g.feeRecipient,
          creator: wallet.publicKey,
          mint: launchMint,
          curve,
          curveVault,
          traderTokenAccount: buyerAta,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
      } catch (e) {
        if (!String(e).includes("AwaitingMigration")) throw e;
        break;
      }
    }

    const preMigrate: any = await (launch.account as any).bondingCurve.fetch(curve);
    assert.isTrue(
      preMigrate.realSolReserves.gte(GRAD_TARGET),
      `curve did not reach the target: ${preMigrate.realSolReserves.toString()}`
    );
    assert.isFalse(preMigrate.complete, "curve should still be open before migrating");

    // ── migrate ──────────────────────────────────────────────────────────────
    const migAuth = pda([MIGRATION_AUTH_SEED], launch.programId);
    const poolState = pda([LAUNCH_POOL_SEED, launchMint.toBuffer()], launch.programId);
    const lpMint = pda([POOL_LP_MINT_SEED, poolState.toBuffer()], cpSwap.programId);
    const ammAuthority = pda([AUTH_SEED], cpSwap.programId);
    const [mint0, mint1] =
      NATIVE_MINT.toBuffer() < launchMint.toBuffer()
        ? [NATIVE_MINT, launchMint]
        : [launchMint, NATIVE_MINT];

    // ── ADVERSARIAL PRECONDITION 2: occupy cp-swap's canonical pool ──────────
    // `create_pool` refuses a `pool_state` that is no longer System-owned, so whoever
    // opens the canonical [POOL_SEED, amm_config, mint0, mint1] pool first bricks a
    // graduation into it. On the launch tier only a permission holder can (the public
    // path is refused, see the last test), so the wallet uses its own permission.
    // `migrate_to_amm` graduates into a PDA of the launch program: if that derivation
    // ever reverts to the canonical one, this test fails with NotApproved.
    const squattedPool = PublicKey.findProgramAddressSync(
      [POOL_SEED, ammConfig.toBuffer(), mint0.toBuffer(), mint1.toBuffer()],
      cpSwap.programId
    )[0];
    {
      // The squatter needs both legs: launch tokens (already bought off the curve
      // above) and a little wrapped SOL.
      const wsolAta = getAssociatedTokenAddressSync(NATIVE_MINT, wallet.publicKey);
      await provider.sendAndConfirm(
        new Transaction()
          .add(
            SystemProgram.transfer({
              fromPubkey: wallet.publicKey,
              toPubkey: wsolAta,
              lamports: LAMPORTS_PER_SOL / 100,
            })
          )
          .add(createSyncNativeInstruction(wsolAta)),
        []
      );
      const squattedLp = pda([POOL_LP_MINT_SEED, squattedPool.toBuffer()], cpSwap.programId);
      await cpSwap.methods
        .initializeWithPermission(new BN(1_000_000), new BN(1_000_000), new BN(0), { bothToken: {} })
        .accountsPartial({
          payer: wallet.publicKey,
          creator: wallet.publicKey,
          ammConfig,
          authority: ammAuthority,
          poolState: squattedPool,
          token0Mint: mint0,
          token1Mint: mint1,
          lpMint: squattedLp,
          payerToken0: getAssociatedTokenAddressSync(mint0, wallet.publicKey),
          payerToken1: getAssociatedTokenAddressSync(mint1, wallet.publicKey),
          payerLpToken: getAssociatedTokenAddressSync(squattedLp, wallet.publicKey),
          token0Vault: pda(
            [POOL_VAULT_SEED, squattedPool.toBuffer(), mint0.toBuffer()],
            cpSwap.programId
          ),
          token1Vault: pda(
            [POOL_VAULT_SEED, squattedPool.toBuffer(), mint1.toBuffer()],
            cpSwap.programId
          ),
          createPoolFee: feeReceiver,
          observationState: pda([OBSERVATION_SEED, squattedPool.toBuffer()], cpSwap.programId),
          permission: pda([PERMISSION_SEED, wallet.publicKey.toBuffer()], cpSwap.programId),
          tokenProgram: TOKEN_PROGRAM_ID,
          token0Program: TOKEN_PROGRAM_ID,
          token1Program: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
      assert.isNotNull(
        await provider.connection.getAccountInfo(squattedPool),
        "the canonical pool must really be occupied for this test to prove anything"
      );
      assert.notEqual(
        squattedPool.toBase58(),
        poolState.toBase58(),
        "the launch must NOT graduate into the address anyone can occupy"
      );
    }

    const rentExemptZero = await provider.connection.getMinimumBalanceForRentExemption(0);
    // cp-swap takes create_pool_fee as a native SOL transfer out of the `creator` —
    // our migration authority — and the migration reserve is what funds it. Measure
    // it across the migration specifically, so a reserve too small to cover the real
    // mainnet fee fails here instead of on mainnet.
    const feeReceiverBefore = BigInt(
      (await provider.connection.getTokenAccountBalance(feeReceiver)).value.amount
    );
    // LCH-08: migration is permissionless, so its caller must end exactly even and every
    // lamport of the reserve it does not spend must reach the venue. The caller here is
    // not the fee payer, so its balance moves only by what migrate_to_amm takes and gives.
    const caller = Keypair.generate();
    await provider.sendAndConfirm(
      new Transaction().add(
        SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: caller.publicKey, lamports: LAMPORTS_PER_SOL })
      ),
      []
    );
    const callerLamportsPre = (await provider.connection.getAccountInfo(caller.publicKey))!.lamports;
    const cfgFeeRecipientPre =
      (await provider.connection.getAccountInfo(cfgFeeRecipient))?.lamports ?? 0;

    const curveInfoPre = await provider.connection.getAccountInfo(curve);
    const curveLamportsPre = curveInfoPre!.lamports;
    const curveRentFloor = await provider.connection.getMinimumBalanceForRentExemption(
      curveInfoPre!.data.length
    );

    const migrateSig: string = await launch.methods
      .migrateToAmm()
      // Nothing had ever executed past the WSOL transfer before the reconciliation
      // barrier landed, so the FULL cost of this instruction (2 ATA creates, 4 of
      // our CPIs, cp-swap `initialize` creating five accounts, the LP burn) has
      // never been measured. Raise the ceiling explicitly so a compute exhaustion
      // can never be mistaken for the lamport-reconciliation bug coming back.
      .preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 })])
      .accountsPartial({
        payer: caller.publicKey,
        global: globalKey,
        feeRecipient: cfgFeeRecipient,
        launchMint,
        curve,
        curveVault,
        wsolMint: NATIVE_MINT,
        // Becomes the pool's `pool_creator` — the only key `collect_creator_fee`
        // will ever accept. Pinned to `curve.creator` by the account constraint.
        creator: wallet.publicKey,
        migrationAuthority: migAuth,
        authWsol: getAssociatedTokenAddressSync(NATIVE_MINT, migAuth, true),
        // `authToken` is left to the IDL, which names the program's own staging address.
        authLp: getAssociatedTokenAddressSync(lpMint, migAuth, true),
        cpSwapProgram: cpSwap.programId,
        ammConfig,
        cpSwapPermission: pda([PERMISSION_SEED, migAuth.toBuffer()], cpSwap.programId),
        ammAuthority,
        poolState,
        lpMint,
        token0Vault: pda([POOL_VAULT_SEED, poolState.toBuffer(), mint0.toBuffer()], cpSwap.programId),
        token1Vault: pda([POOL_VAULT_SEED, poolState.toBuffer(), mint1.toBuffer()], cpSwap.programId),
        createPoolFee: feeReceiver,
        observationState: pda([OBSERVATION_SEED, poolState.toBuffer()], cpSwap.programId),
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([caller])
      .rpc({ skipPreflight: false });

    // ── assert ───────────────────────────────────────────────────────────────
    const post: any = await (launch.account as any).bondingCurve.fetch(curve);
    assert.isTrue(post.complete, "curve must be closed by migration");
    assert.equal(post.pool.toBase58(), poolState.toBase58(), "curve must record its pool");
    assert.equal(post.realTokenReserves.toString(), "0", "all sellable tokens should have moved to the pool");

    // The pool got EXACTLY the curve's sellable reserves. The platform reserve left
    // the vault at create, so it cannot be in the pool.
    assert.equal(
      (
        await provider.connection.getTokenAccountBalance(
          pda([POOL_VAULT_SEED, poolState.toBuffer(), launchMint.toBuffer()], cpSwap.programId)
        )
      ).value.amount,
      preMigrate.realTokenReserves.toString(),
      "the pool must receive exactly the pre-migrate real_token_reserves"
    );
    assert.equal(post.platformReserveTokens.toString(), CARVE.toString(), "the snapshot never moves");
    assert.isTrue(post.platformReserveReleased, "paid at create, and migration never unsets it");
    assert.equal(
      (await tokenBalance(getAssociatedTokenAddressSync(launchMint, cfgFeeRecipient, true))).toString(),
      CARVE.toString(),
      "migration must never touch the treasury's reserve"
    );

    const poolAccount = await provider.connection.getAccountInfo(poolState);
    assert.isNotNull(poolAccount, "the pool must exist on-chain");

    // ── the pool must be able to pay its creator, forever ────────────────────
    //
    // Regression test for the audit finding that Wave 3 phase 02 ("creators earn
    // forever") was bricked BY CONSTRUCTION, per pool, at migration. Both of these
    // are written ONCE, by `pool_state.initialize`, and no cp-swap instruction
    // rewrites either — so a pool that graduates wrong is wrong permanently, and
    // only a NEW launch can fix it.
    //
    //   - `enableCreatorFee` was false on every pool `initialize` could make. It is
    //     the flag, not the rate: the rate lives on the AmmConfig and is still zero
    //     here (`createAmmConfig(..., creator_fee_rate = 0)`), which is the point —
    //     this asserts the option stayed OPEN, not that a fee was turned on.
    //   - `poolCreator` was the migration authority, a PDA no instruction can make
    //     sign, so `collect_creator_fee` — which requires it as a SIGNER — could
    //     never be called by anyone. It must be the launch creator's own wallet.
    const pool: any = await (cpSwap.account as any).poolState.fetch(poolState);
    assert.isTrue(
      pool.enableCreatorFee,
      "pool must be creator-fee capable — `initialize` hardcodes this false, so a " +
        "false here means migration regressed to the wrong cp-swap entry point"
    );
    assert.equal(
      pool.poolCreator.toBase58(),
      wallet.publicKey.toBase58(),
      "pool_creator must be the LAUNCH creator's wallet — anything else can never " +
        "sign collect_creator_fee and the fees are locked in the vaults forever"
    );
    // Creator fees accrue in SOL, never in the launch token: OnlyToken0 when WSOL
    // sorted first, OnlyToken1 otherwise. Paying creators in the illiquid side of
    // their own pool would force them to sell it back through that pool.
    const wsolIsToken0 = NATIVE_MINT.toBuffer() < launchMint.toBuffer();
    assert.equal(
      pool.creatorFeeOn,
      wsolIsToken0 ? 1 : 2,
      "creator fees must be denominated in the WSOL leg"
    );

    // ── the migration reserve must not be MEV ────────────────────────────────
    // The unspent reserve belongs to the venue, not to whoever won the race to call a
    // permissionless instruction (LCH-08). The caller gets back exactly the rent it
    // fronted; the venue gets the reserve less what cp-swap kept for good: the opening
    // fee and the rent of the pool's five new accounts.
    const cfgFeeRecipientPost =
      (await provider.connection.getAccountInfo(cfgFeeRecipient))?.lamports ?? 0;
    const callerLamportsPost = (await provider.connection.getAccountInfo(caller.publicKey))!.lamports;
    assert.equal(callerLamportsPost, callerLamportsPre, "the caller must end exactly even");
    assert.equal(
      cfgFeeRecipientPost - cfgFeeRecipientPre,
      MIGRATION_RESERVE.toNumber() - (await poolRent(launchMint)) - CREATE_POOL_FEE.toNumber(),
      "the venue must receive every lamport of the reserve the pool did not keep"
    );

    // ── report the REAL compute cost ─────────────────────────────────────────
    // A green run prints no program logs, so pinning an explicit CU limit above
    // silently made consumption unobservable — "it passed" says nothing about how
    // close to the ceiling it ran. Read it off the confirmed transaction instead,
    // so the mainnet limit can be set from a measurement rather than a guess, and
    // so a change that inflates this shows up as a number moving.
    let migrateCu: number | undefined;
    for (let i = 0; i < 10 && migrateCu === undefined; i++) {
      const tx = await provider.connection.getTransaction(migrateSig, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      });
      migrateCu = tx?.meta?.computeUnitsConsumed;
      if (migrateCu === undefined) await new Promise((r) => setTimeout(r, 400));
    }
    assert.isDefined(migrateCu, "compute units must be observable for the migration tx");
    console.log(`      migrate_to_amm consumed ${migrateCu} CU (limit 400,000)`);
    assert.isBelow(
      migrateCu!,
      400_000,
      "migration must fit its declared compute limit, with room to spare"
    );

    // ── the lamport move actually landed, and landed EXACTLY ──────────────────
    // `migrate_to_amm` moves `graduation_target + migration_reserve` off the curve
    // by DIRECT lamport mutation, which the runtime only sees once reconciled. A
    // wrong reconciliation is a hard revert, but a wrong AMOUNT is silent, so pin
    // it: the curve must be lighter by exactly that, and never below its rent floor.
    const curveInfoPost = await provider.connection.getAccountInfo(curve);
    assert.equal(
      curveLamportsPre - curveInfoPost!.lamports,
      GRAD_TARGET.add(MIGRATION_RESERVE).toNumber(),
      "the curve must be debited exactly target+reserve"
    );
    assert.isAtLeast(
      curveInfoPost!.lamports,
      curveRentFloor,
      "the curve must stay rent-exempt or the runtime purges it mid-life"
    );

    // The real mainnet pool-creation fee was charged, and the reserve covered it.
    // A zero here means cp-swap skipped its fee branch and the reserve is still
    // unproven, which is the state this test was silently in before.
    assert.equal(
      (
        BigInt((await provider.connection.getTokenAccountBalance(feeReceiver)).value.amount) -
        feeReceiverBefore
      ).toString(),
      CREATE_POOL_FEE.toString(),
      "cp-swap must have charged the full create_pool_fee out of the migration reserve"
    );

    // ── nothing recoverable is left stranded ─────────────────────────────────
    // Migration is permissionless, so `payer` fronts rent on the two staging accounts,
    // and the authority also absorbs whatever the migration reserve over-provisioned.
    // After migration NONE of it is reachable (only the program signs for the
    // authority, and a `complete` curve never releases lamports), so the handler
    // closes the three token accounts and sweeps the authority to zero.
    const authInfo = await provider.connection.getAccountInfo(migAuth);
    assert.isTrue(
      authInfo === null || authInfo.lamports === 0,
      `migration authority must be swept to zero, holds ${authInfo?.lamports ?? 0}`
    );
    // Belt and braces: had the sweep left a partial balance instead, it would have
    // to be rent-exempt or the SVM aborts the whole transaction after the pool was
    // already created.
    if (authInfo !== null && authInfo.lamports > 0) {
      assert.isAtLeast(authInfo.lamports, rentExemptZero, "residual must be rent-exempt");
    }
    for (const [name, addr] of [
      ["auth_wsol", getAssociatedTokenAddressSync(NATIVE_MINT, migAuth, true)],
      ["auth_token", pda([STAGING_SEED, launchMint.toBuffer()], launch.programId)],
      ["auth_lp", getAssociatedTokenAddressSync(lpMint, migAuth, true)],
    ] as [string, PublicKey][]) {
      assert.isNull(await provider.connection.getAccountInfo(addr), `${name} must be closed`);
    }

    // LCH-01: the coins never touched the frozen associated account, which is still
    // there, still frozen and empty, and the vault gave every coin to the pool.
    const old = await getAccount(provider.connection, oldStaging);
    assert.isTrue(old.isFrozen, "the old staging address stays frozen");
    assert.equal(old.amount.toString(), "0");
    assert.equal(
      (await provider.connection.getTokenAccountBalance(curveVault)).value.amount,
      "0",
      "the vault must be empty: the pool received every unsold coin"
    );

    // THE ASSERTION THIS FILE EXISTS FOR. Operator decision: burn the LP so
    // liquidity is permanently locked. A partial burn would leave the published
    // claim false while everything else looked correct.
    const lp = await getMint(provider.connection, lpMint);
    assert.equal(lp.supply.toString(), "0", "LP supply MUST be zero — the burn is the lock");
  });

  it("cannot be migrated twice", async () => {
    // Replay safety. `complete` is set by migration and migrate requires !complete,
    // so a second attempt must be refused. Re-derive the same accounts and try.
    const post: any = await (launch.account as any).bondingCurve.fetch(curve);
    assert.isTrue(post.complete, "precondition: the curve is already migrated");

    const poolState: PublicKey = post.pool;
    const lpMint = pda([POOL_LP_MINT_SEED, poolState.toBuffer()], cpSwap.programId);
    const [mint0, mint1] =
      NATIVE_MINT.toBuffer() < launchMint.toBuffer()
        ? [NATIVE_MINT, launchMint]
        : [launchMint, NATIVE_MINT];

    let rejected = false;
    try {
      await launch.methods
        .migrateToAmm()
        .accountsPartial({
          payer: wallet.publicKey,
          global: pda([GLOBAL_SEED], launch.programId),
          feeRecipient: cfgFeeRecipient,
          launchMint,
          curve,
          curveVault,
          wsolMint: NATIVE_MINT,
          creator: wallet.publicKey,
          migrationAuthority: pda([MIGRATION_AUTH_SEED], launch.programId),
          authWsol: getAssociatedTokenAddressSync(NATIVE_MINT, pda([MIGRATION_AUTH_SEED], launch.programId), true),
          authLp: getAssociatedTokenAddressSync(lpMint, pda([MIGRATION_AUTH_SEED], launch.programId), true),
          cpSwapProgram: cpSwap.programId,
          ammConfig,
          cpSwapPermission: pda(
            [PERMISSION_SEED, pda([MIGRATION_AUTH_SEED], launch.programId).toBuffer()],
            cpSwap.programId
          ),
          ammAuthority: pda([AUTH_SEED], cpSwap.programId),
          poolState,
          lpMint,
          token0Vault: pda([POOL_VAULT_SEED, poolState.toBuffer(), mint0.toBuffer()], cpSwap.programId),
          token1Vault: pda([POOL_VAULT_SEED, poolState.toBuffer(), mint1.toBuffer()], cpSwap.programId),
          createPoolFee: feeReceiver,
          observationState: pda([OBSERVATION_SEED, poolState.toBuffer()], cpSwap.programId),
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
    } catch (e) {
      rejected = true;
      assert.include(
        String(e),
        "AlreadyComplete",
        `rejected, but not with AlreadyComplete — the replay guard may not be what fired. Got: ${e}`
      );
    }
    assert.isTrue(rejected, "a second migration must be refused");
  });

  it("refuses buys and sells once migrated", async () => {
    const globalKey = pda([GLOBAL_SEED], launch.programId);
    const g: any = await (launch.account as any).globalConfig.fetch(globalKey);
    const buyerAta = getAssociatedTokenAddressSync(launchMint, wallet.publicKey);

    let buyFailed = false;
    try {
      await launch.methods
        .buy(new BN(1000), new BN(0))
        .accountsPartial({
          trader: wallet.publicKey,
          global: globalKey,
          feeRecipient: g.feeRecipient,
          creator: wallet.publicKey,
          mint: launchMint,
          curve,
          curveVault,
          traderTokenAccount: buyerAta,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
    } catch (e) {
      // Must be refused BECAUSE the curve is complete. A fully-funded but
      // un-migrated curve also refuses buys (AwaitingMigration), so accepting any
      // failure here would pass even if migration never happened — which is
      // exactly what this test did before.
      buyFailed = String(e).includes("AlreadyComplete");
      if (!buyFailed) throw new Error(`buy failed for the WRONG reason: ${e}`);
    }
    assert.isTrue(buyFailed, "buy must be refused with AlreadyComplete");

    let sellFailed = false;
    try {
      await launch.methods
        .sell(new BN(1000), new BN(0))
        .accountsPartial({
          trader: wallet.publicKey,
          global: globalKey,
          feeRecipient: g.feeRecipient,
          creator: wallet.publicKey,
          mint: launchMint,
          curve,
          curveVault,
          traderTokenAccount: buyerAta,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
    } catch (e) {
      sellFailed = String(e).includes("AlreadyComplete");
      if (!sellFailed) throw new Error(`sell failed for the WRONG reason: ${e}`);
    }
    assert.isTrue(sellFailed, "sell must be refused with AlreadyComplete");
  });

  // ─── the platform reserve, after graduation ─────────────────────────────────
  //
  // The reserve is paid at create (the create-time negatives — wrong recipient,
  // wrong token account, a stranger's pre-created ATA, a rotated recipient — live in
  // tegridy-launch-constraints.test.ts, since none of them needs a graduation).
  // What only a graduated launch can show is that the whole supply is accounted
  // for after migration.

  it("conserves supply end to end, with the reserve still in the treasury's ATA", async () => {
    const c: any = await (launch.account as any).bondingCurve.fetch(curve);
    assert.isTrue(c.complete, "precondition: the launch graduated");
    const treasuryAta = getAssociatedTokenAddressSync(launchMint, cfgFeeRecipient, true);
    assert.equal((await tokenBalance(treasuryAta)).toString(), CARVE.toString());

    // Every token minted is in exactly one of the places this launch can have put
    // it. The squatter's pool holds the 1,000,000 units the adversarial
    // precondition seeded it with; the curve vault and the frozen account hold none.
    const [mint0, mint1] =
      NATIVE_MINT.toBuffer() < launchMint.toBuffer()
        ? [NATIVE_MINT, launchMint]
        : [launchMint, NATIVE_MINT];
    const squattedPool = pda(
      [POOL_SEED, ammConfig.toBuffer(), mint0.toBuffer(), mint1.toBuffer()],
      cpSwap.programId
    );
    const vaultOf = (pool: PublicKey) =>
      pda([POOL_VAULT_SEED, pool.toBuffer(), launchMint.toBuffer()], cpSwap.programId);
    const held =
      (await tokenBalance(curveVault)) +
      (await tokenBalance(vaultOf(c.pool))) +
      (await tokenBalance(vaultOf(squattedPool))) +
      (await tokenBalance(getAssociatedTokenAddressSync(launchMint, wallet.publicKey))) +
      (await tokenBalance(treasuryAta));
    const supply = (await getMint(provider.connection, launchMint)).supply;
    assert.equal(held.toString(), supply.toString(), "supply must be conserved");
    assert.equal(supply.toString(), SUPPLY.toString());
  });

  // ─── the launch tier is the launcher's ──────────────────────────────────────
  //
  // Tier 0 charges no opening fee and the lowest trade fee, because only graduations
  // open pools there. Public `initialize` refuses it, so anyone else pays the tier they
  // pick. Tier 1 is the positive control: the same call and accounts, one config apart.
  it("refuses a public pool on the launch tier, and opens one on a fee tier", async () => {
    const conn = provider.connection;
    const a = await createMint(conn, wallet, wallet.publicKey, null, 9);
    const b = await createMint(conn, wallet, wallet.publicKey, null, 9);
    const [m0, m1] = Buffer.compare(a.toBuffer(), b.toBuffer()) < 0 ? [a, b] : [b, a];
    for (const m of [m0, m1]) {
      const ata = await createAssociatedTokenAccount(conn, wallet, m, wallet.publicKey);
      await mintTo(conn, wallet, m, ata, wallet, 1_000_000_000);
    }
    const open = (config: PublicKey) => {
      const pool = pda([POOL_SEED, config.toBuffer(), m0.toBuffer(), m1.toBuffer()], cpSwap.programId);
      const lp = pda([POOL_LP_MINT_SEED, pool.toBuffer()], cpSwap.programId);
      const send = () =>
        cpSwap.methods
          .initialize(new BN(1_000_000), new BN(1_000_000), new BN(0))
          .accountsPartial({
            creator: wallet.publicKey,
            ammConfig: config,
            authority: pda([AUTH_SEED], cpSwap.programId),
            poolState: pool,
            token0Mint: m0,
            token1Mint: m1,
            lpMint: lp,
            creatorToken0: getAssociatedTokenAddressSync(m0, wallet.publicKey),
            creatorToken1: getAssociatedTokenAddressSync(m1, wallet.publicKey),
            creatorLpToken: getAssociatedTokenAddressSync(lp, wallet.publicKey),
            token0Vault: pda([POOL_VAULT_SEED, pool.toBuffer(), m0.toBuffer()], cpSwap.programId),
            token1Vault: pda([POOL_VAULT_SEED, pool.toBuffer(), m1.toBuffer()], cpSwap.programId),
            createPoolFee: feeReceiver,
            observationState: pda([OBSERVATION_SEED, pool.toBuffer()], cpSwap.programId),
            tokenProgram: TOKEN_PROGRAM_ID,
            token0Program: TOKEN_PROGRAM_ID,
            token1Program: TOKEN_PROGRAM_ID,
            associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
            systemProgram: SystemProgram.programId,
            rent: SYSVAR_RENT_PUBKEY,
          })
          .rpc();
      return { pool, send };
    };

    const launchTier = open(ammConfig);
    let refused = "";
    try {
      await launchTier.send();
    } catch (e) {
      refused = String(e);
    }
    assert.include(refused, "NotApproved", "a public initialize on the launch tier must be refused");
    assert.isNull(await conn.getAccountInfo(launchTier.pool), "no public pool may exist on the launch tier");

    const feeBefore = BigInt((await conn.getTokenAccountBalance(feeReceiver)).value.amount);
    const feeTier = open(publicConfig);
    await feeTier.send();
    const pool: any = await (cpSwap.account as any).poolState.fetch(feeTier.pool);
    assert.equal(pool.ammConfig.toBase58(), publicConfig.toBase58(), "the public pool sits on the fee tier");
    assert.equal(
      (BigInt((await conn.getTokenAccountBalance(feeReceiver)).value.amount) - feeBefore).toString(),
      CREATE_POOL_FEE.toString(),
      "the fee tier charges its opening fee"
    );
  });

  // ─── LCH-05: a launch-tier fee raised after launch ──────────────────────────
  //
  // A curve's reserve is fixed when it is created; the tier's opening fee is read at
  // graduation. Raised past what the reserve can pay, graduation must still open the
  // pool, with the caller paying exactly the difference.
  it("the caller pays the part of a raised opening fee the reserve cannot", async () => {
    const mint = await fullLaunch();
    const highFee = 2 * MIGRATION_RESERVE.toNumber();
    await setTierFee(highFee);
    try {
      const caller = await fundedKeypair(1);
      const callerBefore = await lamportsOf(caller.publicKey);
      const treasuryBefore = await lamportsOf(cfgFeeRecipient);
      const feeBefore = await tokenBalance(feeReceiver);
      await migrate(mint, caller);

      // cp-swap's whole charge: the fee and the rent of the six accounts it opened. The
      // share account is closed again and its rent goes to the venue.
      const shareRent = await provider.connection.getMinimumBalanceForRentExemption(165);
      const charge = highFee + (await poolRent(mint)) + shareRent;
      assert.equal(
        callerBefore - (await lamportsOf(caller.publicKey)),
        charge - MIGRATION_RESERVE.toNumber(),
        "the caller pays exactly what the reserve could not"
      );
      assert.equal((await lamportsOf(cfgFeeRecipient)) - treasuryBefore, shareRent);
      assert.equal((await tokenBalance(feeReceiver)) - feeBefore, BigInt(highFee), "the whole fee was charged");
      const c: any = await (launch.account as any).bondingCurve.fetch(pda([CURVE_SEED, mint.toBuffer()], launch.programId));
      assert.isTrue(c.complete, "the coin graduated");
    } finally {
      await setTierFee(CREATE_POOL_FEE.toNumber());
    }
  });

  // ─── LCH-06: a dust sell after the curve is full ────────────────────────────
  //
  // A sell of a few lamports takes a full curve just under target + reserve, and a buy
  // cannot share a transaction with a graduation that expects the curve full. The
  // caller pays such a gap, up to a small limit; a real sale still makes it wait.
  it("graduates a curve a dust sell left 2 lamports short, the caller paying them", async () => {
    const mint = await fullLaunch();
    const curveKey = pda([CURVE_SEED, mint.toBuffer()], launch.programId);
    const realSol = async (): Promise<string> =>
      ((await (launch.account as any).bondingCurve.fetch(curveKey)) as any).realSolReserves.toString();
    const full = GRAD_TARGET.add(MIGRATION_RESERVE);
    assert.equal(await realSol(), full.toString(), "precondition: full");
    // The fewest tokens whose sale takes `gross` lamports off the curve, at its price now.
    const sellGross = async (gross: bigint) => {
      const c: any = await (launch.account as any).bondingCurve.fetch(curveKey);
      const S = BigInt(c.virtualSolReserves.add(c.realSolReserves).toString());
      const T = BigInt(c.virtualTokenReserves.add(c.realTokenReserves).toString());
      const tokens = (gross * T + (S - gross) - 1n) / (S - gross);
      await launch.methods.sell(new BN(tokens.toString()), new BN(0)).accountsPartial(tradeAccountsFor(mint)).rpc();
    };
    const caller = await fundedKeypair(1);

    // A real sale (20,000 lamports, over the limit): not ready, as before.
    await sellGross(20_000n);
    assert.equal(await realSol(), full.subn(20_000).toString());
    let refused = "";
    try {
      await migrate(mint, caller);
    } catch (e) {
      refused = String(e);
    }
    assert.include(refused, "NotReadyToGraduate");
    await launch.methods.buy(new BN(LAMPORTS_PER_SOL), new BN(0)).accountsPartial(tradeAccountsFor(mint)).rpc();
    assert.equal(await realSol(), full.toString(), "a capped buy refills the curve exactly");

    // Dust: 2 lamports.
    await sellGross(2n);
    assert.equal(await realSol(), full.subn(2).toString(), "precondition: 2 lamports short");
    const callerBefore = await lamportsOf(caller.publicKey);
    const treasuryBefore = await lamportsOf(cfgFeeRecipient);
    await migrate(mint, caller);
    assert.equal(callerBefore - (await lamportsOf(caller.publicKey)), 2, "the caller pays the 2 lamports");
    assert.equal(
      (await lamportsOf(cfgFeeRecipient)) - treasuryBefore,
      MIGRATION_RESERVE.toNumber() - (await poolRent(mint)) - CREATE_POOL_FEE.toNumber(),
      "the venue's share is what it would be on a full curve"
    );
    const c: any = await (launch.account as any).bondingCurve.fetch(curveKey);
    assert.isTrue(c.complete);
    assert.equal(c.realSolReserves.toString(), "0");
  });

  // ─── LCH-13: graduation's last transfer into an empty treasury ──────────────
  //
  // With the treasury at 0 lamports and a reserve just short of cp-swap's charge, the
  // venue's last credit used to land between 1 lamport and the treasury's rent floor,
  // which the runtime refuses after the pool was built. The caller now pays the
  // shortfall and the share account's rent reaches the treasury first.
  it("graduates into an empty treasury when the reserve is just short", async () => {
    const original = cfgFeeRecipient;
    const treasury = await fundedKeypair(1);
    const setRecipient = (k: PublicKey) =>
      launch.methods
        .updateGlobal(null, null, null, null, k, null, null, null, null, null, null, null)
        .accountsPartial({ global: pda([GLOBAL_SEED], launch.programId), authority: wallet.publicKey })
        .remainingAccounts([{ pubkey: k, isSigner: false, isWritable: false }])
        .rpc();
    await setRecipient(treasury.publicKey);
    cfgFeeRecipient = treasury.publicKey;
    const short = 100_000;
    assert.isBelow(short, await provider.connection.getMinimumBalanceForRentExemption(0));
    try {
      const mint = await fullLaunch();
      // cp-swap's own account sizes: price record, pool, two vaults, share mint and account.
      let rent6 = 0;
      for (const n of [4075, 637, 165, 165, 82, 165]) {
        rent6 += await provider.connection.getMinimumBalanceForRentExemption(n);
      }
      await setTierFee(MIGRATION_RESERVE.toNumber() + short - rent6);
      const drain = new Transaction().add(
        SystemProgram.transfer({
          fromPubkey: treasury.publicKey,
          toPubkey: wallet.publicKey,
          lamports: await lamportsOf(treasury.publicKey),
        })
      );
      drain.feePayer = wallet.publicKey;
      await provider.sendAndConfirm(drain, [treasury]);
      assert.equal(await lamportsOf(treasury.publicKey), 0, "precondition: an empty treasury");

      const caller = await fundedKeypair(1);
      const before = await lamportsOf(caller.publicKey);
      await migrate(mint, caller);
      const shareRent = await provider.connection.getMinimumBalanceForRentExemption(165);
      assert.equal((await poolRent(mint)) + shareRent, rent6, "the sizes above are cp-swap's");
      assert.equal(before - (await lamportsOf(caller.publicKey)), short, "the caller pays the shortfall");
      assert.equal(await lamportsOf(treasury.publicKey), shareRent, "the treasury ends rent-exempt");
    } finally {
      await setTierFee(CREATE_POOL_FEE.toNumber());
      await setRecipient(original);
      cfgFeeRecipient = original;
    }
  });

  // ─── LCH-04: a new tier must be a fee tier of the pool program ──────────────
  it("update_global takes a real fee tier, and refuses a pool program account that is not one", async () => {
    const globalKey = pda([GLOBAL_SEED], launch.programId);
    const setTier = (tier: PublicKey) =>
      launch.methods
        .updateGlobal(null, null, null, null, null, null, null, tier, null, null, null, null)
        .accountsPartial({ global: globalKey, authority: wallet.publicKey })
        .remainingAccounts([{ pubkey: tier, isSigner: false, isWritable: false }])
        .rpc();
    // A graduated pool: owned by the pool program, but not a tier.
    const c: any = await (launch.account as any).bondingCurve.fetch(curve);
    let refused = "";
    try {
      await setTier(c.pool);
    } catch (e) {
      refused = String(e);
    }
    assert.include(refused, "NotAFeeTier");
    // POSITIVE CONTROL: the public tier is a real tier, then back to the launch tier.
    await setTier(publicConfig);
    assert.equal(((await (launch.account as any).globalConfig.fetch(globalKey)) as any).ammConfig.toBase58(), publicConfig.toBase58());
    await setTier(ammConfig);
  });
});
