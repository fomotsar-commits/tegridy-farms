/**
 * bayla-ladder — the FIRST EXECUTION of this program, ever.
 *
 * Until this file ran, nothing in `programs/bayla-ladder` had executed anywhere: not
 * mainnet, not devnet, not a validator. It compiled, its pure math was proven on the
 * host, and an 82-agent audit read every line. None of that is the same as running.
 * The audit said so explicitly, and listed what only execution can find: compute-unit
 * consumption (entirely unmeasured, on a program that already blew the OTHER hard SBF
 * limit), real Token-2022 CPI behaviour, `init_if_needed` semantics, actual rent.
 *
 * ## Every rejection has a positive control
 *
 * A reject-path test that fails for an unrelated reason — wrong account order, a
 * missing signer, not enough lamports — passes vacuously and looks like proof. This
 * project has already been bitten by a CI step that went green having compiled
 * nothing. So each constraint is exercised BOTH ways: the happy path must succeed with
 * the same scaffolding, or the rejection tells us nothing about the constraint we think
 * we are testing.
 *
 * ## What CANNOT be tested here, stated so nobody reads silence as coverage
 *
 * `withdraw_matured` on a MATURED position. The minimum lock is 7 days and
 * `solana-test-validator` has no clock warp, so the only reachable assertion is that it
 * correctly refuses an unmatured one. The matured path — and therefore the full
 * penalty-free exit — remains unexecuted. It needs a `solana-program-test` harness with
 * a manipulable clock, which is the obvious next piece of work.
 *
 * The same wall stands in front of two `extend_lock` refusals: `LockExpired` (an ended
 * lock) and `BoostWouldDrop` (a long position extended late onto a shorter rung) both
 * need time to pass. Both are proven on the host instead, in `math.rs`'s
 * `extended_lock` tests, against the one function the instruction calls. So are
 * `add_to_position`'s `NotEnoughLockLeft` and `LockExpired`, and `merge_positions`'
 * `LockExpired` (the `added_to_lock` and `merged_locks` tests).
 *
 * ## Why the IDL is loaded at runtime
 *
 * Same reason as the tegridy-launch suite: `../target/types/...` only exists after
 * `anchor build`, and the dev box cannot build SBF at all. Loading the IDL as JSON
 * keeps this file authorable locally and executable in CI.
 */
import * as anchor from "@coral-xyz/anchor";
import { AnchorProvider, BN, Idl, Program } from "@coral-xyz/anchor";
import {
  AuthorityType,
  createAccount,
  createMint,
  getAccount,
  mintTo,
  setAuthority,
  transferChecked,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
} from "@solana/web3.js";
import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyProgram = Program<Idl>;

const POOL_SEED = Buffer.from("pool");
const POSITION_SEED = Buffer.from("position");
const USER_SEED = Buffer.from("user");
const STAKE_VAULT_SEED = Buffer.from("svault");
const REWARD_VAULT_SEED = Buffer.from("rvault");

const DECIMALS = 6;
const ONE = new BN(10).pow(new BN(DECIMALS));
const tok = (n: number) => new BN(n).mul(ONE);

/** The L-6 floor: 100 whole tokens, bound to the mint's decimals. */
const MIN_STAKE = tok(100);
const DEPOSIT_CAP = tok(1_000_000);
const MAX_WALLET = tok(500_000);

const MIN_LOCK = 7 * 86_400;
const MAX_LOCK = 4 * 365 * 86_400;

function loadProgram(provider: AnchorProvider): AnyProgram {
  const idlPath = path.resolve(__dirname, "../target/idl/bayla_ladder.json");
  const idl = JSON.parse(fs.readFileSync(idlPath, "utf8")) as Idl;
  return new Program(idl, provider) as AnyProgram;
}

/**
 * Anchor surfaces the program's own error NAME; assert on that, never on a number.
 *
 * FIXED 2026-09-17 — this helper used to pass when the instruction SUCCEEDED. The
 * `assert.fail` sat inside the `try`, so its AssertionError was caught by the `catch`
 * below, whose `assert.include(msg, name)` then matched the failure's OWN text
 * ("expected <name>, but the instruction SUCCEEDED" contains <name>). Every rejection
 * test in this file was therefore unproven against success. The L-1 test was the
 * witness: `notify(1, 0)` inside a live window yields a non-zero rate and succeeds, and
 * CI reported it passing. The success branch now fails OUTSIDE the try.
 */
async function rejectsWith(p: Promise<unknown>, name: string, what: string) {
  let outcome: "succeeded" | "rejected" = "succeeded";
  try {
    await p;
  } catch (e) {
    outcome = "rejected";
    const msg = String((e as Error)?.message ?? e);
    assert.include(
      msg,
      name,
      `${what}: expected ${name}, got a different failure — a rejection for the wrong ` +
        `reason proves nothing about the constraint. Full error: ${msg}`
    );
  }
  if (outcome === "succeeded") {
    assert.fail(`${what}: expected ${name}, but the instruction SUCCEEDED`);
  }
}

/** The cluster's own clock (Clock sysvar, unix_timestamp at offset 32), never Date.now(). */
async function chainNow(conn: anchor.web3.Connection): Promise<number> {
  const info = await conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY);
  if (!info || info.data.length < 40) throw new Error("could not read the Clock sysvar");
  return Number(info.data.readBigInt64LE(32));
}

describe("bayla-ladder", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = loadProgram(provider);
  const conn = provider.connection;
  const payer = (provider.wallet as anchor.Wallet).payer;

  /** Mint with BOTH authorities revoked, as the gate demands. Token-2022, like BAYLA. */
  async function cleanMint(
    programId = TOKEN_2022_PROGRAM_ID
  ): Promise<PublicKey> {
    const mint = await createMint(
      conn,
      payer,
      payer.publicKey,
      null,
      DECIMALS,
      undefined,
      undefined,
      programId
    );
    return mint;
  }

  async function fund(
    mint: PublicKey,
    owner: Keypair,
    amount: BN,
    programId = TOKEN_2022_PROGRAM_ID
  ) {
    const ata = await createAccount(
      conn,
      payer,
      mint,
      owner.publicKey,
      undefined,
      undefined,
      programId
    );
    await mintTo(
      conn,
      payer,
      mint,
      ata,
      payer,
      BigInt(amount.toString()),
      [],
      undefined,
      programId
    );
    return ata;
  }

  /**
   * Move tokens to a test wallet AFTER the mint authority has been revoked.
   *
   * `fund` MINTS, which the gate makes impossible the moment `makePool` revokes — and
   * that is not a flaw in the gate, it is the gate working. The first CI run failed
   * five tests on exactly this ("the total supply of this token is fixed"): scaffolding
   * that assumed it could keep minting a fixed-supply token. Everything after pool
   * creation transfers from the payer's pre-minted balance instead.
   */
  async function distribute(
    mint: PublicKey,
    from: PublicKey,
    owner: Keypair,
    amount: BN,
    programId = TOKEN_2022_PROGRAM_ID
  ) {
    const ata = await createAccount(
      conn,
      payer,
      mint,
      owner.publicKey,
      undefined,
      undefined,
      programId
    );
    await transferChecked(
      conn,
      payer,
      from,
      mint,
      ata,
      payer,
      BigInt(amount.toString()),
      DECIMALS,
      [],
      undefined,
      programId
    );
    return ata;
  }

  async function revokeMintAuthority(
    mint: PublicKey,
    programId = TOKEN_2022_PROGRAM_ID
  ) {
    await setAuthority(
      conn,
      payer,
      mint,
      payer,
      AuthorityType.MintTokens,
      null,
      [],
      undefined,
      programId
    );
  }

  function poolPda(mint: PublicKey, nonce: number) {
    return PublicKey.findProgramAddressSync(
      [POOL_SEED, mint.toBuffer(), Buffer.from([nonce])],
      program.programId
    )[0];
  }
  const vaultPda = (seed: Buffer, pool: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [seed, pool.toBuffer()],
      program.programId
    )[0];
  const userPda = (pool: PublicKey, owner: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [USER_SEED, pool.toBuffer(), owner.toBuffer()],
      program.programId
    )[0];
  function positionPda(pool: PublicKey, owner: PublicKey, nonce: number) {
    const n = Buffer.alloc(4);
    n.writeUInt32LE(nonce);
    return PublicKey.findProgramAddressSync(
      [POSITION_SEED, pool.toBuffer(), owner.toBuffer(), n],
      program.programId
    )[0];
  }

  async function newWallet(sol = 5): Promise<Keypair> {
    const kp = Keypair.generate();
    const sig = await conn.requestAirdrop(kp.publicKey, sol * LAMPORTS_PER_SOL);
    await conn.confirmTransaction(sig, "confirmed");
    return kp;
  }

  /** A fully set-up pool with both authorities revoked and the deployer as authority. */
  async function makePool(opts: {
    nonce: number;
    minStake?: BN;
    cap?: BN;
    wallet?: BN;
    programId?: PublicKey;
  }) {
    const programId = opts.programId ?? TOKEN_2022_PROGRAM_ID;
    const mint = await cleanMint(programId);
    // `fund` creates the account AND mints into it. An earlier version called it and
    // then minted again, doubling the balance silently — harmless here, but the kind
    // of scaffolding bug that makes a later assertion mean something other than it says.
    const userAta = await fund(
      mint,
      payer as unknown as Keypair,
      tok(50_000_000),
      programId
    );
    await revokeMintAuthority(mint, programId);

    const pool = poolPda(mint, opts.nonce);
    await program.methods
      .initializePool(
        opts.nonce,
        opts.minStake ?? MIN_STAKE,
        opts.cap ?? DEPOSIT_CAP,
        opts.wallet ?? MAX_WALLET
      )
      .accounts({
        payer: payer.publicKey,
        mint,
        pool,
        stakeVault: vaultPda(STAKE_VAULT_SEED, pool),
        rewardVault: vaultPda(REWARD_VAULT_SEED, pool),
        tokenProgram: programId,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    return { mint, pool, userAta, programId };
  }

  const bal = async (a: PublicKey, programId = TOKEN_2022_PROGRAM_ID) =>
    new BN((await getAccount(conn, a, undefined, programId)).amount.toString());

  // ───────────────────────────── initialize_pool ─────────────────────────────

  describe("initialize_pool", () => {
    it("creates a pool, both vaults, and pins the token program to the mint's owner", async () => {
      const { mint, pool, programId } = await makePool({ nonce: 0 });
      const acct = await program.account.pool.fetch(pool);
      assert.equal(acct.mint.toBase58(), mint.toBase58());
      assert.equal(acct.tokenProgram.toBase58(), programId.toBase58());
      assert.equal(acct.decimals, DECIMALS);
      assert.equal(acct.authority.toBase58(), payer.publicKey.toBase58());
      assert.isFalse(acct.degraded);
      // both vaults exist and are empty
      assert.equal(
        (await bal(vaultPda(STAKE_VAULT_SEED, pool))).toString(),
        "0"
      );
      assert.equal(
        (await bal(vaultPda(REWARD_VAULT_SEED, pool))).toString(),
        "0"
      );
    });

    it("accepts a LEGACY SPL mint too — BOBO/SOY/BRAINLET/RIZZ are not Token-2022", async () => {
      const { pool } = await makePool({
        nonce: 1,
        programId: TOKEN_PROGRAM_ID,
      });
      const acct = await program.account.pool.fetch(pool);
      assert.equal(acct.tokenProgram.toBase58(), TOKEN_PROGRAM_ID.toBase58());
    });

    it("REFUSES a mint that still has a mint authority (audit M-1)", async () => {
      const mint = await cleanMint();
      // deliberately NOT revoked
      const pool = poolPda(mint, 9);
      await rejectsWith(
        program.methods
          .initializePool(9, MIN_STAKE, DEPOSIT_CAP, MAX_WALLET)
          .accounts({
            payer: payer.publicKey,
            mint,
            pool,
            stakeVault: vaultPda(STAKE_VAULT_SEED, pool),
            rewardVault: vaultPda(REWARD_VAULT_SEED, pool),
            tokenProgram: TOKEN_2022_PROGRAM_ID,
            systemProgram: SystemProgram.programId,
          })
          .rpc(),
        "MintHasMintAuthority",
        "a live minter can conjure the exact asset this ladder prices"
      );
    });

    it("REFUSES a mint with a freeze authority — it could freeze the vault itself", async () => {
      const mint = await createMint(
        conn,
        payer,
        payer.publicKey,
        payer.publicKey,
        DECIMALS,
        undefined,
        undefined,
        TOKEN_2022_PROGRAM_ID
      );
      await revokeMintAuthority(mint);
      const pool = poolPda(mint, 10);
      await rejectsWith(
        program.methods
          .initializePool(10, MIN_STAKE, DEPOSIT_CAP, MAX_WALLET)
          .accounts({
            payer: payer.publicKey,
            mint,
            pool,
            stakeVault: vaultPda(STAKE_VAULT_SEED, pool),
            rewardVault: vaultPda(REWARD_VAULT_SEED, pool),
            tokenProgram: TOKEN_2022_PROGRAM_ID,
            systemProgram: SystemProgram.programId,
          })
          .rpc(),
        "MintHasFreezeAuthority",
        "a freeze authority defeats I-1 from outside the program"
      );
    });

    it("REFUSES a min_stake below the decimals-bound floor (audit L-6)", async () => {
      const mint = await cleanMint();
      await revokeMintAuthority(mint);
      const pool = poolPda(mint, 11);
      await rejectsWith(
        program.methods
          .initializePool(11, tok(99), DEPOSIT_CAP, MAX_WALLET) // 99 < 100 whole tokens
          .accounts({
            payer: payer.publicKey,
            mint,
            pool,
            stakeVault: vaultPda(STAKE_VAULT_SEED, pool),
            rewardVault: vaultPda(REWARD_VAULT_SEED, pool),
            tokenProgram: TOKEN_2022_PROGRAM_ID,
            systemProgram: SystemProgram.programId,
          })
          .rpc(),
        "InvalidParameter",
        "a decimals-blind floor is unfixable later: there is no set_min_stake"
      );
    });

    it("REFUSES a per-wallet cap above the pool cap (audit M-4)", async () => {
      const mint = await cleanMint();
      await revokeMintAuthority(mint);
      const pool = poolPda(mint, 12);
      await rejectsWith(
        program.methods
          .initializePool(
            12,
            MIN_STAKE,
            DEPOSIT_CAP,
            DEPOSIT_CAP.add(new BN(1))
          )
          .accounts({
            payer: payer.publicKey,
            mint,
            pool,
            stakeVault: vaultPda(STAKE_VAULT_SEED, pool),
            rewardVault: vaultPda(REWARD_VAULT_SEED, pool),
            tokenProgram: TOKEN_2022_PROGRAM_ID,
            systemProgram: SystemProgram.programId,
          })
          .rpc(),
        "InvalidParameter",
        "both bounds are required so the value cannot be reached by omission"
      );
    });

    it("REFUSES a non-deployer (audit L-5 — the gate that was uncallable)", async () => {
      const stranger = await newWallet();
      const mint = await cleanMint();
      await revokeMintAuthority(mint);
      const pool = poolPda(mint, 13);
      await rejectsWith(
        program.methods
          .initializePool(13, MIN_STAKE, DEPOSIT_CAP, MAX_WALLET)
          .accounts({
            payer: stranger.publicKey,
            mint,
            pool,
            stakeVault: vaultPda(STAKE_VAULT_SEED, pool),
            rewardVault: vaultPda(REWARD_VAULT_SEED, pool),
            tokenProgram: TOKEN_2022_PROGRAM_ID,
            systemProgram: SystemProgram.programId,
          })
          .signers([stranger])
          .rpc(),
        "NotDeployAuthority",
        "an unprotected initializer hands the first caller the pool"
      );
    });
  });

  // ───────────────────────────────── stake ─────────────────────────────────

  describe("stake", () => {
    let ctx: Awaited<ReturnType<typeof makePool>>;
    let alice: Keypair;
    let aliceAta: PublicKey;

    before(async () => {
      ctx = await makePool({ nonce: 20 });
      alice = await newWallet();
      aliceAta = await distribute(ctx.mint, ctx.userAta, alice, tok(600_000));
    });

    const stakeIx = (
      owner: Keypair,
      ownerAta: PublicKey,
      nonce: number,
      amount: BN,
      lock: number
    ) =>
      program.methods
        .stake(amount, new BN(lock))
        .accounts({
          owner: owner.publicKey,
          pool: ctx.pool,
          mint: ctx.mint,
          userStats: userPda(ctx.pool, owner.publicKey),
          position: positionPda(ctx.pool, owner.publicKey, nonce),
          ownerAta,
          stakeVault: vaultPda(STAKE_VAULT_SEED, ctx.pool),
          tokenProgram: ctx.programId,
          systemProgram: SystemProgram.programId,
        })
        .signers([owner]);

    it("POSITIVE CONTROL: opens a position and the ledger agrees with the vault", async () => {
      await stakeIx(alice, aliceAta, 0, tok(1_000), MAX_LOCK).rpc();
      const pos = await program.account.position.fetch(
        positionPda(ctx.pool, alice.publicKey, 0)
      );
      assert.equal(pos.amount.toString(), tok(1_000).toString());
      // 4.00x at the top rung: weight = amount * 40_000 / 10_000
      assert.equal(pos.weight.toString(), tok(4_000).toString());

      const pool = await program.account.pool.fetch(ctx.pool);
      assert.equal(pool.totalPrincipal.toString(), tok(1_000).toString());
      assert.equal(pool.totalWeighted.toString(), tok(4_000).toString());
      // I-1: the vault holds at least what the ledger claims
      assert.isTrue(
        (await bal(vaultPda(STAKE_VAULT_SEED, ctx.pool))).gte(
          pool.totalPrincipal
        )
      );

      const us = await program.account.userStats.fetch(
        userPda(ctx.pool, alice.publicKey)
      );
      assert.equal(us.nextNonce, 1);
      assert.equal(us.openPositions, 1);
      assert.equal(us.principal.toString(), tok(1_000).toString());
    });

    it("gives a 7-day lock the 0.40x floor, not the 4.00x top", async () => {
      await stakeIx(alice, aliceAta, 1, tok(1_000), MIN_LOCK).rpc();
      const pos = await program.account.position.fetch(
        positionPda(ctx.pool, alice.publicKey, 1)
      );
      assert.equal(pos.weight.toString(), tok(400).toString());
    });

    it("REFUSES below min_stake", async () =>
      rejectsWith(
        stakeIx(alice, aliceAta, 2, tok(99), MIN_LOCK).rpc(),
        "BelowMinStake",
        "measured on what ARRIVED, not what was asked for"
      ));

    it("REFUSES a lock shorter than 7 days", async () =>
      rejectsWith(
        stakeIx(alice, aliceAta, 2, tok(1_000), MIN_LOCK - 1).rpc(),
        "LockTooShort",
        ""
      ));

    it("REFUSES a lock longer than 4 years", async () =>
      rejectsWith(
        stakeIx(alice, aliceAta, 2, tok(1_000), MAX_LOCK + 1).rpc(),
        "LockTooLong",
        ""
      ));

    it("REFUSES more than this wallet's share (audit M-4)", async () =>
      rejectsWith(
        stakeIx(alice, aliceAta, 2, MAX_WALLET, MIN_LOCK).rpc(),
        "WalletCapExceeded",
        "one wallet could otherwise occupy a whole low-cap pool and refuse everyone else"
      ));
  });

  // ─────────────────────── the reward engine, end to end ───────────────────────

  describe("rewards", () => {
    let ctx: Awaited<ReturnType<typeof makePool>>;
    let bob: Keypair;
    let bobAta: PublicKey;

    before(async () => {
      ctx = await makePool({ nonce: 30 });
      bob = await newWallet();
      bobAta = await distribute(ctx.mint, ctx.userAta, bob, tok(100_000));
      await program.methods
        .stake(tok(10_000), new BN(MAX_LOCK))
        .accounts({
          owner: bob.publicKey,
          pool: ctx.pool,
          mint: ctx.mint,
          userStats: userPda(ctx.pool, bob.publicKey),
          position: positionPda(ctx.pool, bob.publicKey, 0),
          ownerAta: bobAta,
          stakeVault: vaultPda(STAKE_VAULT_SEED, ctx.pool),
          tokenProgram: ctx.programId,
          systemProgram: SystemProgram.programId,
        })
        .signers([bob])
        .rpc();
    });

    const notify = (amount: BN, fromBudget: BN) =>
      program.methods.notifyReward(amount, fromBudget).accounts({
        authority: payer.publicKey,
        pool: ctx.pool,
        mint: ctx.mint,
        funderAta: ctx.userAta,
        rewardVault: vaultPda(REWARD_VAULT_SEED, ctx.pool),
        tokenProgram: ctx.programId,
      });

    // MOVED ABOVE the positive control on 2026-09-17. It must run while this pool has
    // NEVER been funded (period_finish == 0), which makes `notify(1, 0)` a FRESH window:
    // rate = 1 / 7,776,000 = 0 -> RewardRateTooSmall, deterministically. Run inside a
    // live window it was never a refusal at all — the fold-in gives a non-zero rate and
    // the call SUCCEEDED, which the old `rejectsWith` reported as a pass — and with the
    // rate guard it would now be refused for a different reason, depending on timing.
    it("REFUSES an amount too small to express as a per-second rate (audit L-1)", async () => {
      const before = await program.account.pool.fetch(ctx.pool);
      assert.equal(before.periodFinish.toString(), "0", "precondition: a never-funded pool");
      await rejectsWith(
        notify(new BN(1), new BN(0)).rpc(),
        "RewardRateTooSmall",
        "a 1-unit reload truncated to rate 0, extended the window 90 days, and emitted nothing"
      );
    });

    it("POSITIVE CONTROL: funds a 90-day window and sets a per-second rate", async () => {
      await notify(tok(90_000), new BN(0)).rpc();
      const pool = await program.account.pool.fetch(ctx.pool);
      assert.isTrue(pool.rewardRate.gt(new BN(0)), "rate must be non-zero");
      assert.equal(
        pool.rewardFundedCumulative.toString(),
        tok(90_000).toString(),
        "only tokens moved IN by notify_reward are counted as funding"
      );
      assert.isTrue(pool.periodFinish.toNumber() > 0);
    });

    it("THE RATE GUARD: a dust reload inside a live window is REFUSED (review I07)", async () => {
      // The zero-cost grief: `notify_reward(0, 1)` mid-window re-spreads the unspent tail
      // over a fresh 90 days and lowers the rate. Before 2026-09-17 a copied authority key
      // could repeat it forever. Runs straight after the positive control, so the window
      // is live.
      const before = await program.account.pool.fetch(ctx.pool);
      // TIMING, handled rather than hoped for: in the SAME chain second as the last
      // notify nothing has been emitted, so `(1 + remaining x R) / D` floors back to R —
      // the rate genuinely holds and the guard correctly lets it through. Wait on the
      // cluster clock (never the wall clock) until at least one second has elapsed.
      const lastNotify = before.lastUpdateTime.toNumber();
      for (let i = 0; i < 40 && (await chainNow(conn)) <= lastNotify; i++) {
        await new Promise((r) => setTimeout(r, 500));
      }
      assert.isAbove(await chainNow(conn), lastNotify, "the chain clock never advanced");
      assert.isBelow(await chainNow(conn), before.periodFinish.toNumber(), "the window must be live");

      await rejectsWith(
        notify(new BN(0), new BN(1)).rpc(),
        "RewardRateWouldDecrease",
        "a 1-unit from_budget reload inside a live window lowered the rate — the guard is not wired"
      );
      const after = await program.account.pool.fetch(ctx.pool);
      assert.equal(after.rewardRate.toString(), before.rewardRate.toString(), "rate unchanged");
      assert.equal(after.periodFinish.toString(), before.periodFinish.toString(), "window not extended");
    });

    it("REFUSES scheduling nothing at all", async () =>
      rejectsWith(notify(new BN(0), new BN(0)).rpc(), "ZeroAmount", ""));

    it("REFUSES a non-authority", async () => {
      const stranger = await newWallet();
      const strangerAta = await distribute(
        ctx.mint,
        ctx.userAta,
        stranger,
        tok(1_000)
      );
      await rejectsWith(
        program.methods
          .notifyReward(tok(100), new BN(0))
          .accounts({
            authority: stranger.publicKey,
            pool: ctx.pool,
            mint: ctx.mint,
            funderAta: strangerAta,
            rewardVault: vaultPda(REWARD_VAULT_SEED, ctx.pool),
            tokenProgram: ctx.programId,
          })
          .signers([stranger])
          .rpc(),
        "Unauthorized",
        ""
      );
    });

    it("pays a claim, and the payout comes from the REWARD vault only (I-12)", async () => {
      const before = await bal(bobAta);
      const svBefore = await bal(vaultPda(STAKE_VAULT_SEED, ctx.pool));
      await program.methods
        .claim()
        .accounts({
          owner: bob.publicKey,
          pool: ctx.pool,
          mint: ctx.mint,
          position: positionPda(ctx.pool, bob.publicKey, 0),
          ownerAta: bobAta,
          rewardVault: vaultPda(REWARD_VAULT_SEED, ctx.pool),
          tokenProgram: ctx.programId,
        })
        .signers([bob])
        .rpc();
      assert.isTrue(
        (await bal(bobAta)).gt(before),
        "a claim must actually pay"
      );
      assert.equal(
        (await bal(vaultPda(STAKE_VAULT_SEED, ctx.pool))).toString(),
        svBefore.toString(),
        "a reward payout must never touch the stake vault"
      );
    });

    it("accepts a rate below one raw unit per unit of weight: only a rate of 0 is refused", async () => {
      // The accumulator carries its remainder, so such a rate still pays out (math.rs
      // `per_second_checkpoints_do_not_shred_the_emission`). The L-1 test above keeps 0 refused.
      const c = await makePool({ nonce: 31 });
      const whale = await newWallet();
      const whaleAta = await distribute(c.mint, c.userAta, whale, tok(300_000));
      await program.methods
        .stake(tok(300_000), new BN(MAX_LOCK))
        .accounts({
          owner: whale.publicKey,
          pool: c.pool,
          mint: c.mint,
          userStats: userPda(c.pool, whale.publicKey),
          position: positionPda(c.pool, whale.publicKey, 0),
          ownerAta: whaleAta,
          stakeVault: vaultPda(STAKE_VAULT_SEED, c.pool),
          tokenProgram: c.programId,
          systemProgram: SystemProgram.programId,
        })
        .signers([whale])
        .rpc();
      // 300,000 tokens at 4.00x is 1.2e12 of weight: above 1 x PRECISION, the old bar for a
      // rate of 1.
      const staked = await program.account.pool.fetch(c.pool);
      assert.equal(staked.totalWeighted.toString(), "1200000000000");
      // A four-year window's length in raw units is one raw unit a second.
      await program.methods
        .notifyReward(new BN(MAX_LOCK), new BN(0))
        .accounts({
          authority: payer.publicKey,
          pool: c.pool,
          mint: c.mint,
          funderAta: c.userAta,
          rewardVault: vaultPda(REWARD_VAULT_SEED, c.pool),
          tokenProgram: c.programId,
        })
        .rpc();
      const funded = await program.account.pool.fetch(c.pool);
      assert.equal(funded.rewardRate.toString(), "1");
    });
  });

  // ───────────────────────────────── the exits ─────────────────────────────────

  describe("exits", () => {
    let ctx: Awaited<ReturnType<typeof makePool>>;
    let carol: Keypair;
    let carolAta: PublicKey;

    beforeEach(async () => {
      ctx = await makePool({ nonce: 40 + Math.floor(Math.random() * 200) });
      carol = await newWallet();
      carolAta = await distribute(ctx.mint, ctx.userAta, carol, tok(100_000));
      await program.methods
        .stake(tok(10_000), new BN(MAX_LOCK))
        .accounts({
          owner: carol.publicKey,
          pool: ctx.pool,
          mint: ctx.mint,
          userStats: userPda(ctx.pool, carol.publicKey),
          position: positionPda(ctx.pool, carol.publicKey, 0),
          ownerAta: carolAta,
          stakeVault: vaultPda(STAKE_VAULT_SEED, ctx.pool),
          tokenProgram: ctx.programId,
          systemProgram: SystemProgram.programId,
        })
        .signers([carol])
        .rpc();
    });

    const exitAccounts = () => ({
      owner: carol.publicKey,
      pool: ctx.pool,
      mint: ctx.mint,
      userStats: userPda(ctx.pool, carol.publicKey),
      position: positionPda(ctx.pool, carol.publicKey, 0),
      ownerAta: carolAta,
      stakeVault: vaultPda(STAKE_VAULT_SEED, ctx.pool),
      rewardVault: vaultPda(REWARD_VAULT_SEED, ctx.pool),
      tokenProgram: ctx.programId,
    });

    it("withdraw_matured REFUSES an unmatured position", async () =>
      rejectsWith(
        program.methods
          .withdrawMatured()
          .accounts(exitAccounts())
          .signers([carol])
          .rpc(),
        "StillLocked",
        "NOTE: the MATURED path cannot be reached without a clock warp — see the header"
      ));

    it("early_exit on a 4-year lock takes the 75% cap, and the penalty lands in the REWARD vault", async () => {
      const before = await bal(carolAta);
      const rvBefore = await bal(vaultPda(REWARD_VAULT_SEED, ctx.pool));
      await program.methods
        .earlyExit()
        .accounts(exitAccounts())
        .signers([carol])
        .rpc();

      const out = (await bal(carolAta)).sub(before);
      // veYFI's schedule, min(time_left / 4y, 75%) (owner decision 2026-09-17). The beforeEach
      // lock is MAX_LOCK, so time_left is over three years and the cap applies exactly:
      // 10,000 staked -> 7,500 penalty, 2,500 back.
      const penalty = tok(10_000).mul(new BN(3)).div(new BN(4));
      assert.equal(penalty.toString(), tok(7_500).toString(), "arithmetic of the fixture");
      assert.equal(
        out.toString(),
        tok(10_000).sub(penalty).toString(),
        "must receive 25% of principal"
      );
      assert.equal(
        (await bal(vaultPda(REWARD_VAULT_SEED, ctx.pool)))
          .sub(rvBefore)
          .toString(),
        penalty.toString(),
        "the penalty must be RETAINED as reward budget, not burned or swept away"
      );
      const pool = await program.account.pool.fetch(ctx.pool);
      assert.equal(
        pool.penaltyCollectedCumulative.toString(),
        penalty.toString()
      );
      // I-7: the position is DELETED, not zeroed
      assert.isNull(
        await conn.getAccountInfo(positionPda(ctx.pool, carol.publicKey, 0))
      );
      // M-4: the wallet's allocation is released
      const us = await program.account.userStats.fetch(
        userPda(ctx.pool, carol.publicKey)
      );
      assert.equal(
        us.principal.toString(),
        "0",
        "an exit must free the wallet's allocation"
      );
    });

    it("a 7-day lock left early pays veYFI's time-left share, nowhere near the 75% cap", async () => {
      // penalty = amount x min(time_left / 4y, 75%), two floors as veYFI does them. A 7-day
      // lock exited straight away has at most 7 days left, so it forfeits at most 7/1460 of
      // principal (~0.48%). Bounded, not exact: the exit's clock second is not known in
      // advance. A flat 75% here would forfeit 7,500; the schedule forfeits under 48.
      const nonce = 1;
      await program.methods
        .stake(tok(10_000), new BN(MIN_LOCK))
        .accounts({
          owner: carol.publicKey,
          pool: ctx.pool,
          mint: ctx.mint,
          userStats: userPda(ctx.pool, carol.publicKey),
          position: positionPda(ctx.pool, carol.publicKey, nonce),
          ownerAta: carolAta,
          stakeVault: vaultPda(STAKE_VAULT_SEED, ctx.pool),
          tokenProgram: ctx.programId,
          systemProgram: SystemProgram.programId,
        })
        .signers([carol])
        .rpc();
      const before = await bal(carolAta);
      const rvBefore = await bal(vaultPda(REWARD_VAULT_SEED, ctx.pool));
      await program.methods
        .earlyExit()
        .accounts({ ...exitAccounts(), position: positionPda(ctx.pool, carol.publicKey, nonce) })
        .signers([carol])
        .rpc();

      const penalty = tok(10_000).sub((await bal(carolAta)).sub(before));
      const SCALE = new BN(10).pow(new BN(18));
      const charge = (secsLeft: number) =>
        tok(10_000).mul(new BN(secsLeft).mul(SCALE).div(new BN(MAX_LOCK))).div(SCALE);
      const upper = charge(MIN_LOCK);
      const lower = charge(MIN_LOCK - 600);
      assert.isTrue(
        penalty.lte(upper) && penalty.gte(lower),
        `penalty ${penalty.toString()} is outside [${lower.toString()}, ${upper.toString()}]`
      );
      assert.isTrue(penalty.gtn(0), "a locked early exit must still pay something");
      assert.equal(
        (await bal(vaultPda(REWARD_VAULT_SEED, ctx.pool))).sub(rvBefore).toString(),
        penalty.toString(),
        "the time-left penalty is retained as reward budget, exactly as the capped one"
      );
      assert.isNull(
        await conn.getAccountInfo(positionPda(ctx.pool, carol.publicKey, nonce))
      );
    });

    it("THE CENTRAL PROMISE: emergency_withdraw returns principal with an EMPTY reward vault", async () => {
      // The reward vault has never been funded in this pool. On the rented rail this
      // is Streamflow 6012 — claim AND unstake revert, and principal is held hostage
      // by a funding gap. Here the hatch does not even name the reward vault.
      assert.equal(
        (await bal(vaultPda(REWARD_VAULT_SEED, ctx.pool))).toString(),
        "0"
      );
      const before = await bal(carolAta);
      await program.methods
        .emergencyWithdraw()
        .accounts({
          owner: carol.publicKey,
          pool: ctx.pool,
          mint: ctx.mint,
          userStats: userPda(ctx.pool, carol.publicKey),
          position: positionPda(ctx.pool, carol.publicKey, 0),
          ownerAta: carolAta,
          stakeVault: vaultPda(STAKE_VAULT_SEED, ctx.pool),
          tokenProgram: ctx.programId,
        })
        .signers([carol])
        .rpc();
      const out = (await bal(carolAta)).sub(before);
      assert.equal(
        out.toString(),
        tok(2_500).toString(),
        "25% out on a 4-year lock (the hatch charges the same capped 75% as early_exit)"
      );
      const pool = await program.account.pool.fetch(ctx.pool);
      assert.equal(
        pool.orphanedPenalty.toString(),
        tok(7_500).toString(),
        "the hatch cannot reach the reward vault, so the penalty parks for the sweep"
      );
      assert.isTrue(
        (await bal(vaultPda(STAKE_VAULT_SEED, ctx.pool))).gte(
          pool.totalPrincipal
        ),
        "I-1 must hold after the hatch"
      );
    });

    it("sweep_orphaned_penalty carries it across, permissionlessly", async () => {
      await program.methods
        .emergencyWithdraw()
        .accounts({
          owner: carol.publicKey,
          pool: ctx.pool,
          mint: ctx.mint,
          userStats: userPda(ctx.pool, carol.publicKey),
          position: positionPda(ctx.pool, carol.publicKey, 0),
          ownerAta: carolAta,
          stakeVault: vaultPda(STAKE_VAULT_SEED, ctx.pool),
          tokenProgram: ctx.programId,
        })
        .signers([carol])
        .rpc();

      // NO `.signers([...])` — and the first CI run proved why. Passing one gave
      // "unknown signer": the Sweep Accounts struct declares no Signer at all, so
      // Anchor has nothing to attach it to. The instruction genuinely needs no
      // authority; only a fee payer, which the provider supplies.
      await program.methods
        .sweepOrphanedPenalty()
        .accounts({
          pool: ctx.pool,
          mint: ctx.mint,
          stakeVault: vaultPda(STAKE_VAULT_SEED, ctx.pool),
          rewardVault: vaultPda(REWARD_VAULT_SEED, ctx.pool),
          tokenProgram: ctx.programId,
        })
        .rpc();

      assert.equal(
        (await bal(vaultPda(REWARD_VAULT_SEED, ctx.pool))).toString(),
        tok(7_500).toString()
      );
      const pool = await program.account.pool.fetch(ctx.pool);
      assert.equal(pool.orphanedPenalty.toString(), "0");
      assert.equal(
        pool.penaltyCollectedCumulative.toString(),
        tok(7_500).toString()
      );
    });

    it("AUDIT H-1: a retained penalty is SCHEDULABLE with no fresh capital", async () => {
      // This is the finding that mattered most. Before the fix the rate was a pure
      // function of the freshly-transferred `amount`, so the penalty a leaver left behind
      // (25% when H-1 was found; up to 75%, by time left, since 2026-09-17) could never be
      // scheduled at all.
      // A `notify_reward(0, penalty)` was impossible: `amount > 0` was required.
      // This pool has never been funded (period_finish == 0), so the rate guard does not
      // apply here; mid-window, a penalty-only reload would be refused unless it covers
      // what the window has emitted since the last notify.
      await program.methods
        .earlyExit()
        .accounts(exitAccounts())
        .signers([carol])
        .rpc();
      const penalty = tok(7_500);
      assert.equal(
        (await bal(vaultPda(REWARD_VAULT_SEED, ctx.pool))).toString(),
        penalty.toString()
      );

      await program.methods
        .notifyReward(new BN(0), penalty)
        .accounts({
          authority: payer.publicKey,
          pool: ctx.pool,
          mint: ctx.mint,
          funderAta: ctx.userAta,
          rewardVault: vaultPda(REWARD_VAULT_SEED, ctx.pool),
          tokenProgram: ctx.programId,
        })
        .rpc();

      const pool = await program.account.pool.fetch(ctx.pool);
      assert.isTrue(
        pool.rewardRate.gt(new BN(0)),
        "the retained penalty must become a real rate"
      );
      assert.equal(
        pool.rewardFundedCumulative.toString(),
        "0",
        "and it must NOT be counted as authority funding — the split is the point"
      );
    });
  });

  // ──────────────────────────────── extend_lock ────────────────────────────────

  describe("extend_lock", () => {
    const YEAR = 365 * 86_400;
    const PRECISION = new BN(10).pow(new BN(12));
    let ctx: Awaited<ReturnType<typeof makePool>>;
    let erin: Keypair;
    let erinAta: PublicKey;

    before(async () => {
      ctx = await makePool({ nonce: 70 });
      erin = await newWallet();
      erinAta = await distribute(ctx.mint, ctx.userAta, erin, tok(100_000));
      await program.methods
        .stake(tok(10_000), new BN(YEAR))
        .accounts({
          owner: erin.publicKey,
          pool: ctx.pool,
          mint: ctx.mint,
          userStats: userPda(ctx.pool, erin.publicKey),
          position: positionPda(ctx.pool, erin.publicKey, 0),
          ownerAta: erinAta,
          stakeVault: vaultPda(STAKE_VAULT_SEED, ctx.pool),
          tokenProgram: ctx.programId,
          systemProgram: SystemProgram.programId,
        })
        .signers([erin])
        .rpc();
      // A live window, so "settle at the old weight first" has something to settle.
      await program.methods
        .notifyReward(tok(90_000), new BN(0))
        .accounts({
          authority: payer.publicKey,
          pool: ctx.pool,
          mint: ctx.mint,
          funderAta: ctx.userAta,
          rewardVault: vaultPda(REWARD_VAULT_SEED, ctx.pool),
          tokenProgram: ctx.programId,
        })
        .rpc();
    });

    const extend = (signer: Keypair, lock: number) =>
      program.methods
        .extendLock(new BN(lock))
        .accounts({
          owner: signer.publicKey,
          pool: ctx.pool,
          position: positionPda(ctx.pool, erin.publicKey, 0),
        })
        .signers([signer]);

    it("REFUSES a stranger: only the position's owner may lengthen it", async () =>
      rejectsWith(
        extend(await newWallet(), MAX_LOCK).rpc(),
        "ConstraintSeeds",
        "anyone could otherwise lock someone else's principal for four more years"
      ));

    it("REFUSES a lock longer than four years", async () =>
      rejectsWith(extend(erin, MAX_LOCK + 1).rpc(), "LockTooLong", ""));

    it("REFUSES a lock shorter than seven days", async () =>
      rejectsWith(extend(erin, MIN_LOCK - 1).rpc(), "LockTooShort", ""));

    it("REFUSES a lock that ends no later than the current one", async () =>
      rejectsWith(extend(erin, 30 * 86_400).rpc(), "LockNotExtended", "a shorter lock is no extension"));

    it("POSITIVE CONTROL: a 1-year position moves to 4 years, settled at its OLD weight first", async () => {
      const position = positionPda(ctx.pool, erin.publicKey, 0);
      const before = await program.account.position.fetch(position);
      const poolBefore = await program.account.pool.fetch(ctx.pool);
      const svBefore = await bal(vaultPda(STAKE_VAULT_SEED, ctx.pool));
      const rvBefore = await bal(vaultPda(REWARD_VAULT_SEED, ctx.pool));
      // At least one chain second inside the window, so there is accrual to settle.
      const t0 = poolBefore.lastUpdateTime.toNumber();
      for (let i = 0; i < 40 && (await chainNow(conn)) <= t0; i++) {
        await new Promise((r) => setTimeout(r, 500));
      }
      const lo = await chainNow(conn);
      assert.isAbove(lo, t0, "the chain clock never advanced");

      await extend(erin, MAX_LOCK).rpc();

      const hi = await chainNow(conn);
      const after = await program.account.position.fetch(position);
      const poolAfter = await program.account.pool.fetch(ctx.pool);

      // Priced from now: exactly the weight a fresh four-year stake gets, x4.00.
      assert.equal(after.weight.toString(), tok(40_000).toString());
      assert.isAtLeast(after.lockEnd.toNumber(), lo + MAX_LOCK, "the new lock is counted from now");
      assert.isAtMost(after.lockEnd.toNumber(), hi + MAX_LOCK);
      assert.equal(
        poolAfter.totalWeighted.toString(),
        poolBefore.totalWeighted.sub(before.weight).add(after.weight).toString(),
        "the divisor moves by exactly the difference"
      );
      // Settled at the OLD weight: the time served at x1.29 is banked at x1.29, not x4.00.
      const owed = before.weight
        .mul(poolAfter.rewardPerWeightStored.sub(before.rewardPerWeightPaid))
        .div(PRECISION)
        .add(before.rewardsOwed);
      assert.isTrue(owed.gt(new BN(0)), "precondition: there was accrual to settle");
      assert.equal(after.rewardsOwed.toString(), owed.toString(), "settled at the OLD weight");
      assert.equal(after.rewardPerWeightPaid.toString(), poolAfter.rewardPerWeightStored.toString());
      // What it must not touch: principal, and both vaults (it is handed neither).
      assert.equal(after.amount.toString(), before.amount.toString());
      assert.equal(poolAfter.totalPrincipal.toString(), poolBefore.totalPrincipal.toString());
      assert.equal((await bal(vaultPda(STAKE_VAULT_SEED, ctx.pool))).toString(), svBefore.toString());
      assert.equal((await bal(vaultPda(REWARD_VAULT_SEED, ctx.pool))).toString(), rvBefore.toString());
    });

    it("REFUSES going back down: one year is no extension of a four-year lock", async () =>
      rejectsWith(extend(erin, YEAR).rpc(), "LockNotExtended", ""));

    it("the longer lock prices the early exit: leaving now takes the 75% cap", async () => {
      const before = await bal(erinAta);
      await program.methods
        .earlyExit()
        .accounts({
          owner: erin.publicKey,
          pool: ctx.pool,
          mint: ctx.mint,
          userStats: userPda(ctx.pool, erin.publicKey),
          position: positionPda(ctx.pool, erin.publicKey, 0),
          ownerAta: erinAta,
          stakeVault: vaultPda(STAKE_VAULT_SEED, ctx.pool),
          rewardVault: vaultPda(REWARD_VAULT_SEED, ctx.pool),
          tokenProgram: ctx.programId,
        })
        .signers([erin])
        .rpc();
      // Principal back = 25% of 10,000; rewards come on top, so the floor is 2,500.
      const got = (await bal(erinAta)).sub(before);
      assert.isTrue(got.gte(tok(2_500)), `got ${got.toString()}`);
      assert.isTrue(got.lt(tok(2_600)), "a four-year lock left at once must not pay the one-year rate");
    });
  });

  // ─────────────────────── add_to_position and merge_positions ───────────────────────

  describe("add_to_position and merge_positions", () => {
    const YEAR = 365 * 86_400;
    const PRECISION = new BN(10).pow(new BN(12));
    /** math.rs `boost_bps`, line for line. */
    const boostBps = (secs: number) =>
      secs <= MIN_LOCK
        ? 4_000
        : secs >= MAX_LOCK
          ? 40_000
          : 4_000 + Math.floor(((secs - MIN_LOCK) * 36_000) / (MAX_LOCK - MIN_LOCK));
    const weightFor = (amount: BN, secs: number) =>
      amount.mul(new BN(boostBps(secs))).div(new BN(10_000));

    let ctx: Awaited<ReturnType<typeof makePool>>;
    let gail: Keypair;
    let gailAta: PublicKey;
    let harry: Keypair;

    /** Some refusals are Anchor's, and which constraint it checks first is its business. */
    async function rejectsWithOneOf(p: Promise<unknown>, names: string[], what: string) {
      let msg = "";
      let succeeded = false;
      try {
        await p;
        succeeded = true;
      } catch (e) {
        msg = String((e as Error)?.message ?? e);
      }
      if (succeeded) assert.fail(`${what}: expected one of ${names.join(", ")}, but the instruction SUCCEEDED`);
      assert.isTrue(
        names.some((n) => msg.includes(n)),
        `${what}: expected one of ${names.join(", ")}, got a different failure: ${msg}`
      );
    }

    const stake = (who: Keypair, ata: PublicKey, nonce: number, amount: BN, lock: number) =>
      program.methods
        .stake(amount, new BN(lock))
        .accounts({
          owner: who.publicKey,
          pool: ctx.pool,
          mint: ctx.mint,
          userStats: userPda(ctx.pool, who.publicKey),
          position: positionPda(ctx.pool, who.publicKey, nonce),
          ownerAta: ata,
          stakeVault: vaultPda(STAKE_VAULT_SEED, ctx.pool),
          tokenProgram: ctx.programId,
          systemProgram: SystemProgram.programId,
        })
        .signers([who]);
    /** `signer` acts on GAIL's records: a stranger signing is the refusal under test. */
    const add = (signer: Keypair, nonce: number, amount: BN) =>
      program.methods
        .addToPosition(amount)
        .accounts({
          owner: signer.publicKey,
          pool: ctx.pool,
          mint: ctx.mint,
          userStats: userPda(ctx.pool, gail.publicKey),
          position: positionPda(ctx.pool, gail.publicKey, nonce),
          ownerAta: gailAta,
          stakeVault: vaultPda(STAKE_VAULT_SEED, ctx.pool),
          tokenProgram: ctx.programId,
        })
        .signers([signer]);
    const merge = (signer: Keypair, keep: number, from: PublicKey) =>
      program.methods
        .mergePositions()
        .accounts({
          owner: signer.publicKey,
          pool: ctx.pool,
          userStats: userPda(ctx.pool, gail.publicKey),
          position: positionPda(ctx.pool, gail.publicKey, keep),
          from,
        })
        .signers([signer]);
    const gails = (nonce: number) => positionPda(ctx.pool, gail.publicKey, nonce);

    /** Wait for at least one chain second past `t`, so a checkpoint has accrual to settle. */
    async function pastChainSecond(t: number) {
      for (let i = 0; i < 40 && (await chainNow(conn)) <= t; i++) {
        await new Promise((r) => setTimeout(r, 500));
      }
      const now = await chainNow(conn);
      assert.isAbove(now, t, "the chain clock never advanced");
      return now;
    }

    before(async () => {
      ctx = await makePool({ nonce: 80 });
      gail = await newWallet();
      gailAta = await distribute(ctx.mint, ctx.userAta, gail, tok(600_000));
      harry = await newWallet();
      const harryAta = await distribute(ctx.mint, ctx.userAta, harry, tok(10_000));
      await stake(gail, gailAta, 0, tok(10_000), YEAR).rpc();
      await stake(gail, gailAta, 1, tok(2_000), MAX_LOCK).rpc();
      await stake(gail, gailAta, 2, tok(3_000), MAX_LOCK).rpc();
      await stake(harry, harryAta, 0, tok(1_000), MAX_LOCK).rpc();
      // A live window, so "settle at the old weight first" has something to settle.
      await program.methods
        .notifyReward(tok(90_000), new BN(0))
        .accounts({
          authority: payer.publicKey,
          pool: ctx.pool,
          mint: ctx.mint,
          funderAta: ctx.userAta,
          rewardVault: vaultPda(REWARD_VAULT_SEED, ctx.pool),
          tokenProgram: ctx.programId,
        })
        .rpc();
    });

    // ── add ──

    it("add REFUSES a stranger: only the position's owner may add to it", async () =>
      rejectsWithOneOf(
        add(await newWallet(), 0, tok(1_000)).rpc(),
        ["ConstraintSeeds", "ConstraintHasOne"],
        "a stranger could otherwise lengthen nothing but reprice someone else's position"
      ));

    it("add REFUSES nothing", async () => rejectsWith(add(gail, 0, new BN(0)).rpc(), "ZeroAmount", ""));

    it("add REFUSES below min_stake, measured on what ARRIVED", async () =>
      rejectsWith(add(gail, 0, tok(99)).rpc(), "BelowMinStake", "dust top-ups are dust stakes"));

    it("add REFUSES more than this wallet's share (audit M-4), counted with what it already holds", async () =>
      // 15,000 staked + 490,000 = 505,000 > the 500,000 share, far under the 1,000,000 pool cap.
      rejectsWith(add(gail, 0, tok(490_000)).rpc(), "WalletCapExceeded", "the share is the wallet's, not the stake's"));

    it("POSITIVE CONTROL: add prices the new tokens on the time LEFT and settles at the OLD weight first", async () => {
      const position = gails(0);
      const before = await program.account.position.fetch(position);
      const poolBefore = await program.account.pool.fetch(ctx.pool);
      const usBefore = await program.account.userStats.fetch(userPda(ctx.pool, gail.publicKey));
      const svBefore = await bal(vaultPda(STAKE_VAULT_SEED, ctx.pool));
      const lo = await pastChainSecond(poolBefore.lastUpdateTime.toNumber());

      await add(gail, 0, tok(5_000)).rpc();

      const hi = await chainNow(conn);
      const after = await program.account.position.fetch(position);
      const poolAfter = await program.account.pool.fetch(ctx.pool);
      const usAfter = await program.account.userStats.fetch(userPda(ctx.pool, gail.publicKey));
      const end = before.lockEnd.toNumber();

      assert.equal(after.lockEnd.toString(), before.lockEnd.toString(), "a top-up does not move the end");
      assert.equal(after.amount.toString(), before.amount.add(tok(5_000)).toString());
      // The old tokens keep their weight; the new ones get a fresh stake ending on the same day.
      const added = after.weight.sub(before.weight);
      assert.isTrue(added.gte(weightFor(tok(5_000), end - hi)), `added ${added.toString()}`);
      assert.isTrue(added.lte(weightFor(tok(5_000), end - lo)), `added ${added.toString()}`);
      assert.isTrue(added.lt(weightFor(tok(5_000), MAX_LOCK)), "not the top rung: the lock is a one-year one");
      assert.equal(
        poolAfter.totalWeighted.toString(),
        poolBefore.totalWeighted.add(added).toString(),
        "the divisor moves by exactly the added weight"
      );
      // Settled at the OLD weight.
      const owed = before.weight
        .mul(poolAfter.rewardPerWeightStored.sub(before.rewardPerWeightPaid))
        .div(PRECISION)
        .add(before.rewardsOwed);
      assert.isTrue(owed.gt(new BN(0)), "precondition: there was accrual to settle");
      assert.equal(after.rewardsOwed.toString(), owed.toString(), "settled at the OLD weight");
      assert.equal(after.rewardPerWeightPaid.toString(), poolAfter.rewardPerWeightStored.toString());
      // The money rules: pool, wallet and vault all agree, and no position was opened.
      assert.equal(poolAfter.totalPrincipal.toString(), poolBefore.totalPrincipal.add(tok(5_000)).toString());
      assert.equal(usAfter.principal.toString(), usBefore.principal.add(tok(5_000)).toString());
      assert.equal(usAfter.openPositions, usBefore.openPositions);
      assert.equal(usAfter.nextNonce, usBefore.nextNonce);
      assert.equal(
        (await bal(vaultPda(STAKE_VAULT_SEED, ctx.pool))).toString(),
        svBefore.add(tok(5_000)).toString()
      );
      // The stamp: weight bought now is weight set now.
      assert.isAtLeast(after.weightSetAt.toNumber(), lo);
      assert.isAtMost(after.weightSetAt.toNumber(), hi);
    });

    // ── merge ──

    it("merge REFUSES the same position twice: counted twice, its principal would double", async () =>
      rejectsWithOneOf(
        merge(gail, 1, gails(1)).rpc(),
        ["SamePosition", "ConstraintDuplicateMutableAccount"],
        "one position merged into itself"
      ));

    it("merge REFUSES a stranger", async () =>
      rejectsWithOneOf(merge(await newWallet(), 1, gails(2)).rpc(), ["ConstraintSeeds", "ConstraintHasOne"], ""));

    it("merge REFUSES another wallet's position", async () =>
      rejectsWithOneOf(
        merge(gail, 1, positionPda(ctx.pool, harry.publicKey, 0)).rpc(),
        ["ConstraintSeeds", "ConstraintHasOne"],
        "gail could otherwise take in harry's tokens"
      ));

    it("POSITIVE CONTROL: two four-year locks become one, nothing re-priced, a slot freed, the rent returned", async () => {
      const keep = gails(1);
      const gone = gails(2);
      const a = await program.account.position.fetch(keep);
      const b = await program.account.position.fetch(gone);
      const poolBefore = await program.account.pool.fetch(ctx.pool);
      const usBefore = await program.account.userStats.fetch(userPda(ctx.pool, gail.publicKey));
      const sv = await bal(vaultPda(STAKE_VAULT_SEED, ctx.pool));
      const rv = await bal(vaultPda(REWARD_VAULT_SEED, ctx.pool));
      const rent = (await conn.getAccountInfo(gone))!.lamports;
      const solBefore = await conn.getBalance(gail.publicKey);
      await pastChainSecond(poolBefore.lastUpdateTime.toNumber());

      await merge(gail, 1, gone).rpc();

      assert.isNull(await conn.getAccountInfo(gone), "the merged-away position is deleted (I-7)");
      const after = await program.account.position.fetch(keep);
      const poolAfter = await program.account.pool.fetch(ctx.pool);
      const usAfter = await program.account.userStats.fetch(userPda(ctx.pool, gail.publicKey));
      assert.equal(after.amount.toString(), a.amount.add(b.amount).toString());
      assert.equal(after.weight.toString(), a.weight.add(b.weight).toString(), "the sum, never re-priced");
      assert.equal(after.lockEnd.toString(), BN.max(a.lockEnd, b.lockEnd).toString(), "the later end");
      assert.equal(after.weightSetAt.toString(), BN.max(a.weightSetAt, b.weightSetAt).toString(), "the later stamp");
      // Both settled at their own weight; both balances owed travel to the kept one.
      const rpw = poolAfter.rewardPerWeightStored;
      const owedOf = (p: typeof a) => p.weight.mul(rpw.sub(p.rewardPerWeightPaid)).div(PRECISION).add(p.rewardsOwed);
      assert.isTrue(owedOf(b).gt(new BN(0)), "precondition: the closed one had rewards to carry");
      assert.equal(after.rewardsOwed.toString(), owedOf(a).add(owedOf(b)).toString(), "nothing owed is lost");
      // The ledger: only the count moves.
      assert.equal(poolAfter.totalWeighted.toString(), poolBefore.totalWeighted.toString());
      assert.equal(poolAfter.totalPrincipal.toString(), poolBefore.totalPrincipal.toString());
      assert.equal(usAfter.principal.toString(), usBefore.principal.toString());
      assert.equal(usAfter.openPositions, usBefore.openPositions - 1, "a slot freed");
      assert.equal(usAfter.nextNonce, usBefore.nextNonce, "nonces never go back (L-9)");
      assert.equal((await bal(vaultPda(STAKE_VAULT_SEED, ctx.pool))).toString(), sv.toString());
      assert.equal((await bal(vaultPda(REWARD_VAULT_SEED, ctx.pool))).toString(), rv.toString());
      assert.equal(await conn.getBalance(gail.publicKey), solBefore + rent, "the closed record's rent, to its owner");
    });

    it("merge REFUSES a position already merged away", async () =>
      rejectsWithOneOf(merge(gail, 1, gails(2)).rpc(), ["AccountNotInitialized"], "a deleted record stays deleted"));

    it("the combined lock prices the early exit on all of it: leaving now takes the 75% cap", async () => {
      const before = await bal(gailAta);
      await program.methods
        .earlyExit()
        .accounts({
          owner: gail.publicKey,
          pool: ctx.pool,
          mint: ctx.mint,
          userStats: userPda(ctx.pool, gail.publicKey),
          position: gails(1),
          ownerAta: gailAta,
          stakeVault: vaultPda(STAKE_VAULT_SEED, ctx.pool),
          rewardVault: vaultPda(REWARD_VAULT_SEED, ctx.pool),
          tokenProgram: ctx.programId,
        })
        .signers([gail])
        .rpc();
      // Principal back = 25% of 5,000; rewards on top are a few seconds' worth.
      const got = (await bal(gailAta)).sub(before);
      assert.isTrue(got.gte(tok(1_250)), `got ${got.toString()}`);
      assert.isTrue(got.lt(tok(1_260)), `got ${got.toString()}`);
    });
  });

  // ──────────────────────────── the admin surface ────────────────────────────

  describe("admin", () => {
    let ctx: Awaited<ReturnType<typeof makePool>>;
    before(async () => {
      ctx = await makePool({ nonce: 60 });
    });

    it("cap raises are raise-only, timelocked, and cancellable (audit I-13 / L-7)", async () => {
      await rejectsWith(
        program.methods
          .proposeCapRaise(tok(1))
          .accounts({ authority: payer.publicKey, pool: ctx.pool })
          .rpc(),
        "CapCanOnlyRaise",
        "a cap must never be lowered out from under a depositor"
      );
      await program.methods
        .proposeCapRaise(DEPOSIT_CAP.mul(new BN(2)))
        .accounts({ authority: payer.publicKey, pool: ctx.pool })
        .rpc();
      await rejectsWith(
        program.methods.executeCapRaise().accounts({ pool: ctx.pool }).rpc(),
        "TimelockNotElapsed",
        "48h must actually elapse"
      );
      // L-7: the authority can abandon its own proposal
      await program.methods
        .cancelCapRaise()
        .accounts({ authority: payer.publicKey, pool: ctx.pool })
        .rpc();
      const pool = await program.account.pool.fetch(ctx.pool);
      assert.equal(pool.pendingCap.toString(), "0");
      await rejectsWith(
        program.methods
          .cancelCapRaise()
          .accounts({ authority: payer.publicKey, pool: ctx.pool })
          .rpc(),
        "NoPendingChange",
        ""
      );
    });

    it("raise_wallet_cap: authority-only, raise-only, bounded by the pool cap, and stake obeys it", async () => {
      const ctx3 = await makePool({ nonce: 62 });
      const whale = await newWallet();
      const whaleAta = await distribute(ctx3.mint, ctx3.userAta, whale, tok(800_000));
      const stakeOver = (nonce: number) =>
        program.methods
          .stake(MAX_WALLET.add(tok(100)), new BN(MIN_LOCK))
          .accounts({
            owner: whale.publicKey,
            pool: ctx3.pool,
            mint: ctx3.mint,
            userStats: userPda(ctx3.pool, whale.publicKey),
            position: positionPda(ctx3.pool, whale.publicKey, nonce),
            ownerAta: whaleAta,
            stakeVault: vaultPda(STAKE_VAULT_SEED, ctx3.pool),
            tokenProgram: ctx3.programId,
            systemProgram: SystemProgram.programId,
          })
          .signers([whale])
          .rpc();
      const raise = (amount: BN) =>
        program.methods
          .raiseWalletCap(amount)
          .accounts({ authority: payer.publicKey, pool: ctx3.pool })
          .rpc();

      // Before: 500,100 is over the 500,000 limit.
      await rejectsWith(stakeOver(0), "WalletCapExceeded", "the old limit must still bind before the raise");

      await rejectsWith(
        program.methods
          .raiseWalletCap(tok(800_000))
          .accounts({ authority: whale.publicKey, pool: ctx3.pool })
          .signers([whale])
          .rpc(),
        "Unauthorized",
        "only the pool authority may raise the limit"
      );
      await rejectsWith(raise(MAX_WALLET), "CapCanOnlyRaise", "an equal limit is not a raise");
      await rejectsWith(raise(MAX_WALLET.sub(new BN(1))), "CapCanOnlyRaise", "the limit must never be lowered");
      await rejectsWith(
        raise(DEPOSIT_CAP.add(new BN(1))),
        "InvalidParameter",
        "the per-wallet limit may never exceed the pool cap (audit M-4)"
      );

      // POSITIVE CONTROL: exactly the pool cap is allowed, and the stake path reads it.
      await raise(DEPOSIT_CAP);
      const after = await program.account.pool.fetch(ctx3.pool);
      assert.equal(after.maxWalletPrincipal.toString(), DEPOSIT_CAP.toString());
      assert.equal(after.depositCap.toString(), DEPOSIT_CAP.toString(), "the pool cap is untouched");
      await stakeOver(0);
      const stats = await program.account.userStats.fetch(userPda(ctx3.pool, whale.publicKey));
      assert.equal(stats.principal.toString(), MAX_WALLET.add(tok(100)).toString());
    });

    it("declare_degraded is ONE-WAY, closes the pool, and frees only weight set before its notice (audit M-3)", async () => {
      const ctx2 = await makePool({ nonce: 61 });
      const [dave, frank, mallory, gwen] = [await newWallet(), await newWallet(), await newWallet(), await newWallet()];
      const ata = new Map<Keypair, PublicKey>();
      for (const w of [dave, frank, mallory, gwen]) {
        ata.set(w, await distribute(ctx2.mint, ctx2.userAta, w, tok(10_000), ctx2.programId));
      }
      const stake = (who: Keypair, nonce: number, amount: BN, lock: number) =>
        program.methods
          .stake(amount, new BN(lock))
          .accounts({
            owner: who.publicKey,
            pool: ctx2.pool,
            mint: ctx2.mint,
            userStats: userPda(ctx2.pool, who.publicKey),
            position: positionPda(ctx2.pool, who.publicKey, nonce),
            ownerAta: ata.get(who)!,
            stakeVault: vaultPda(STAKE_VAULT_SEED, ctx2.pool),
            tokenProgram: ctx2.programId,
            systemProgram: SystemProgram.programId,
          })
          .signers([who]);
      const extend = (who: Keypair, nonce: number, lock: number) =>
        program.methods
          .extendLock(new BN(lock))
          .accounts({
            owner: who.publicKey,
            pool: ctx2.pool,
            position: positionPda(ctx2.pool, who.publicKey, nonce),
          })
          .signers([who]);
      const addTo = (who: Keypair, nonce: number, amount: BN) =>
        program.methods
          .addToPosition(amount)
          .accounts({
            owner: who.publicKey,
            pool: ctx2.pool,
            mint: ctx2.mint,
            userStats: userPda(ctx2.pool, who.publicKey),
            position: positionPda(ctx2.pool, who.publicKey, nonce),
            ownerAta: ata.get(who)!,
            stakeVault: vaultPda(STAKE_VAULT_SEED, ctx2.pool),
            tokenProgram: ctx2.programId,
          })
          .signers([who]);
      const mergeInto = (who: Keypair, keep: number, from: number) =>
        program.methods
          .mergePositions()
          .accounts({
            owner: who.publicKey,
            pool: ctx2.pool,
            userStats: userPda(ctx2.pool, who.publicKey),
            position: positionPda(ctx2.pool, who.publicKey, keep),
            from: positionPda(ctx2.pool, who.publicKey, from),
          })
          .signers([who]);
      const degrade = (noticeStart: number) =>
        program.methods
          .declareDegraded(new BN(noticeStart))
          .accounts({ authority: payer.publicKey, pool: ctx2.pool });
      /** What `who` received from leaving position `nonce` through `door`. */
      const leave = async (who: Keypair, nonce: number, door: "earlyExit" | "emergencyWithdraw") => {
        const before = await bal(ata.get(who)!, ctx2.programId);
        const accounts = {
          owner: who.publicKey,
          pool: ctx2.pool,
          mint: ctx2.mint,
          userStats: userPda(ctx2.pool, who.publicKey),
          position: positionPda(ctx2.pool, who.publicKey, nonce),
          ownerAta: ata.get(who)!,
          stakeVault: vaultPda(STAKE_VAULT_SEED, ctx2.pool),
          tokenProgram: ctx2.programId,
        };
        await (door === "earlyExit"
          ? program.methods
              .earlyExit()
              .accounts({ ...accounts, rewardVault: vaultPda(REWARD_VAULT_SEED, ctx2.pool) })
          : program.methods.emergencyWithdraw().accounts(accounts)
        )
          .signers([who])
          .rpc();
        return (await bal(ata.get(who)!, ctx2.programId)).sub(before).toString();
      };

      // Before the notice. POSITIVE CONTROLS for the refusals below: same scaffolding.
      await stake(dave, 0, tok(1_000), MIN_LOCK).rpc();
      await extend(dave, 0, 30 * 86_400).rpc();
      await stake(dave, 1, tok(1_000), MIN_LOCK).rpc();
      await stake(frank, 0, tok(1_000), MIN_LOCK).rpc();
      // gwen: POSITIVE CONTROLS for the add and merge refusals, on her own records.
      await stake(gwen, 0, tok(1_000), MAX_LOCK).rpc();
      await stake(gwen, 1, tok(1_000), MAX_LOCK).rpc();
      await stake(gwen, 2, tok(1_000), MAX_LOCK).rpc();
      await addTo(gwen, 0, tok(1_000)).rpc();
      await mergeInto(gwen, 1, 2).rpc();

      // The notice begins: the moment the authority's proposal is made public.
      const noticeStart = await chainNow(conn);
      for (let i = 0; i < 40 && (await chainNow(conn)) <= noticeStart; i++) {
        await new Promise((r) => setTimeout(r, 500));
      }
      assert.isAbove(await chainNow(conn), noticeStart, "the chain clock never advanced");

      // During the notice: a buyer takes the top rung, and frank lengthens onto it.
      await stake(mallory, 0, tok(10_000), MAX_LOCK).rpc();
      await extend(frank, 0, MAX_LOCK).rpc();

      await rejectsWith(
        degrade((await chainNow(conn)) + 3_600).rpc(),
        "InvalidParameter",
        "a notice that has not begun yet is no notice"
      );
      for (const early of [0, -1]) {
        await rejectsWith(
          degrade(early).rpc(),
          "InvalidParameter",
          `a notice start of ${early} would charge weight set before any real notice`
        );
      }
      await degrade(noticeStart).rpc();
      const flagged = await program.account.pool.fetch(ctx2.pool);
      assert.isTrue(flagged.degraded);
      assert.equal(flagged.degradedNoticeStart.toString(), String(noticeStart));

      await rejectsWith(
        extend(dave, 0, MAX_LOCK).rpc(),
        "PoolDegraded",
        "a degraded pool takes no new commitment"
      );
      await rejectsWith(
        stake(dave, 2, tok(1_000), MAX_LOCK).rpc(),
        "PoolDegraded",
        "otherwise the 4.00x rung is buyable with no lock at all"
      );
      await rejectsWith(
        addTo(gwen, 0, tok(1_000)).rpc(),
        "PoolDegraded",
        "a top-up is new money, and the doors are free"
      );
      await rejectsWith(mergeInto(gwen, 0, 1).rpc(), "PoolDegraded", "a degraded pool takes no new commitment");
      await rejectsWith(degrade(noticeStart).rpc(), "AlreadyDegraded", "the flag is one-way");

      // Weight set during the notice keeps the normal penalty, through either door: four
      // years left, so the 75% cap.
      assert.equal(await leave(mallory, 0, "earlyExit"), tok(2_500).toString(), "the buyer must pay");
      assert.equal(await leave(frank, 0, "emergencyWithdraw"), tok(250).toString(), "so must a lengthener");
      const after = await program.account.pool.fetch(ctx2.pool);
      assert.equal(after.orphanedPenalty.toString(), tok(750).toString(), "the hatch's penalty parks for the sweep");

      // Weight set before the notice leaves free, through either door.
      assert.equal(await leave(dave, 0, "earlyExit"), tok(1_000).toString(), "an earlier staker leaves free");
      assert.equal(await leave(dave, 1, "emergencyWithdraw"), tok(1_000).toString(), "through the hatch too");

      // Nobody can stake into it now, so it takes no fresh reward tokens. POSITIVE CONTROL,
      // same scaffolding: budget already in its reward vault (the buyer's 7,500 penalty)
      // can still be scheduled.
      const notify = (amount: BN, fromBudget: BN) =>
        program.methods.notifyReward(amount, fromBudget).accounts({
          authority: payer.publicKey,
          pool: ctx2.pool,
          mint: ctx2.mint,
          funderAta: ctx2.userAta,
          rewardVault: vaultPda(REWARD_VAULT_SEED, ctx2.pool),
          tokenProgram: ctx2.programId,
        });
      await rejectsWith(
        notify(tok(1_000), new BN(0)).rpc(),
        "PoolDegraded",
        "fresh reward tokens went into a pool nobody can stake into"
      );
      await notify(new BN(0), tok(7_500)).rpc();
      const scheduled = await program.account.pool.fetch(ctx2.pool);
      assert.isTrue(scheduled.rewardRate.gt(new BN(0)), "budget already in the vault stays schedulable");
      assert.equal(scheduled.rewardFundedCumulative.toString(), "0", "and no fresh token went in");
    });

    it("authority rotation is two-step and the incoming key must sign", async () => {
      const next = await newWallet();
      await program.methods
        .proposeAuthority(next.publicKey)
        .accounts({ authority: payer.publicKey, pool: ctx.pool })
        .rpc();
      await rejectsWith(
        program.methods
          .acceptAuthority()
          .accounts({ pending: payer.publicKey, pool: ctx.pool })
          .rpc(),
        "Unauthorized",
        "only the PROPOSED key may accept"
      );
      await program.methods
        .acceptAuthority()
        .accounts({ pending: next.publicKey, pool: ctx.pool })
        .signers([next])
        .rpc();
      const pool = await program.account.pool.fetch(ctx.pool);
      assert.equal(pool.authority.toBase58(), next.publicKey.toBase58());
    });
  });

  // ─────────────────────── compute units, finally measured ───────────────────────

  describe("compute units (audit: entirely unmeasured before this)", () => {
    it("reports CU for every instruction on the principal path", async () => {
      const ctx = await makePool({ nonce: 90 });
      const eve = await newWallet();
      const eveAta = await distribute(ctx.mint, ctx.userAta, eve, tok(50_000));
      const used: Record<string, number> = {};

      /**
       * A measurement that cannot be taken must FAIL, never vanish.
       *
       * The first green run printed exactly ONE instruction and passed. `.rpc()`
       * returns before the transaction is queryable, so `getTransaction` gave null
       * for three of four, `?? -1` turned that into a sentinel, and both the print
       * and the assertion were guarded by `if (v >= 0)` — three quarters of the
       * measurement silently disappeared and the suite reported success. An
       * unreadable value rendering as fine is the exact bug class this repo has a
       * standing rule against, written by me into my own test.
       */
      const measure = async (name: string, sig: string) => {
        for (let i = 0; i < 30; i++) {
          const tx = await conn.getTransaction(sig, {
            commitment: "confirmed",
            maxSupportedTransactionVersion: 0,
          });
          const cu = tx?.meta?.computeUnitsConsumed;
          if (typeof cu === "number") {
            used[name] = cu;
            return;
          }
          await new Promise((r) => setTimeout(r, 500));
        }
        assert.fail(
          `could not read compute units for ${name} (sig ${sig}) after 15s — ` +
            `a measurement that cannot be taken must fail, not be skipped`
        );
      };

      // (initialize_pool ran inside makePool above; its signature is not returned,
      //  so it is measured separately when that helper is refactored to hand it back.
      //  An earlier version called measure() with an EMPTY signature, which fails the
      //  RPC with "Invalid param: WrongSize" — a measurement of nothing, reported as
      //  a test failure rather than silently as a zero, which is the right direction.)
      const s1 = await program.methods
        .stake(tok(10_000), new BN(MAX_LOCK))
        .accounts({
          owner: eve.publicKey,
          pool: ctx.pool,
          mint: ctx.mint,
          userStats: userPda(ctx.pool, eve.publicKey),
          position: positionPda(ctx.pool, eve.publicKey, 0),
          ownerAta: eveAta,
          stakeVault: vaultPda(STAKE_VAULT_SEED, ctx.pool),
          tokenProgram: ctx.programId,
          systemProgram: SystemProgram.programId,
        })
        .signers([eve])
        .rpc();
      await measure("stake", s1);

      const s2 = await program.methods
        .notifyReward(tok(90_000), new BN(0))
        .accounts({
          authority: payer.publicKey,
          pool: ctx.pool,
          mint: ctx.mint,
          funderAta: ctx.userAta,
          rewardVault: vaultPda(REWARD_VAULT_SEED, ctx.pool),
          tokenProgram: ctx.programId,
        })
        .rpc();
      await measure("notify_reward", s2);

      const s3 = await program.methods
        .claim()
        .accounts({
          owner: eve.publicKey,
          pool: ctx.pool,
          mint: ctx.mint,
          position: positionPda(ctx.pool, eve.publicKey, 0),
          ownerAta: eveAta,
          rewardVault: vaultPda(REWARD_VAULT_SEED, ctx.pool),
          tokenProgram: ctx.programId,
        })
        .signers([eve])
        .rpc();
      await measure("claim", s3);

      const s5 = await program.methods
        .addToPosition(tok(1_000))
        .accounts({
          owner: eve.publicKey,
          pool: ctx.pool,
          mint: ctx.mint,
          userStats: userPda(ctx.pool, eve.publicKey),
          position: positionPda(ctx.pool, eve.publicKey, 0),
          ownerAta: eveAta,
          stakeVault: vaultPda(STAKE_VAULT_SEED, ctx.pool),
          tokenProgram: ctx.programId,
        })
        .signers([eve])
        .rpc();
      await measure("add_to_position", s5);

      // A second position to merge in: it is opened with the same `stake`, not measured twice.
      await program.methods
        .stake(tok(1_000), new BN(MAX_LOCK))
        .accounts({
          owner: eve.publicKey,
          pool: ctx.pool,
          mint: ctx.mint,
          userStats: userPda(ctx.pool, eve.publicKey),
          position: positionPda(ctx.pool, eve.publicKey, 1),
          ownerAta: eveAta,
          stakeVault: vaultPda(STAKE_VAULT_SEED, ctx.pool),
          tokenProgram: ctx.programId,
          systemProgram: SystemProgram.programId,
        })
        .signers([eve])
        .rpc();
      const s6 = await program.methods
        .mergePositions()
        .accounts({
          owner: eve.publicKey,
          pool: ctx.pool,
          userStats: userPda(ctx.pool, eve.publicKey),
          position: positionPda(ctx.pool, eve.publicKey, 0),
          from: positionPda(ctx.pool, eve.publicKey, 1),
        })
        .signers([eve])
        .rpc();
      await measure("merge_positions", s6);

      // Exit is the heaviest: three transfer_checked CPIs, a reload and a close.
      const s4 = await program.methods
        .earlyExit()
        .accounts({
          owner: eve.publicKey,
          pool: ctx.pool,
          mint: ctx.mint,
          userStats: userPda(ctx.pool, eve.publicKey),
          position: positionPda(ctx.pool, eve.publicKey, 0),
          ownerAta: eveAta,
          stakeVault: vaultPda(STAKE_VAULT_SEED, ctx.pool),
          rewardVault: vaultPda(REWARD_VAULT_SEED, ctx.pool),
          tokenProgram: ctx.programId,
        })
        .signers([eve])
        .rpc();
      await measure("early_exit", s4);

      // eslint-disable-next-line no-console
      console.log("\n    COMPUTE UNITS CONSUMED");
      for (const [k, v] of Object.entries(used)) {
        // eslint-disable-next-line no-console
        console.log(`      ${k.padEnd(22)} ${v.toLocaleString()}`);
      }
      // Pin the COUNT, so a measurement that stops being taken fails loudly rather
      // than shrinking the report.
      assert.equal(
        Object.keys(used).length,
        6,
        "every instruction on the principal path must be measured"
      );
      // The default per-instruction budget is 200k. Anything close to it is a
      // principal-path failure waiting for a busier pool. No `if` guard here: an
      // instruction that could not be measured has already failed in `measure`.
      for (const [k, v] of Object.entries(used)) {
        assert.isBelow(v, 200_000, `${k} is at or over the default CU budget`);
      }
    });
  });
});
