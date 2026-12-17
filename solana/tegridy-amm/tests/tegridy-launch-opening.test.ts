/**
 * The owner's launcher choices of 2026-12-07, on a local validator:
 *
 *   - the opening fee: a buy in a coin's first 60 seconds pays 50% falling in a straight
 *     line to the coin's own 1%, split creator/venue like any fee; a sell pays only 1%;
 *   - the steeper curve: `update_global` can set the virtual tokens, so a coin's price
 *     rises about 15x from its first buy to graduation instead of about 2x.
 *
 * Runs after the constraints suite in CI (same validator, same settings account) and on
 * its own: `before` creates the settings if no suite has. It sets the live mainnet fee
 * terms (1%, half to the creator) for its launches and puts the old values back after.
 * Curves are read from raw bytes, so the suite also runs (and fails by assertion, not by
 * decoding) against a build from before these changes: the red half of law 7.
 */
import * as anchor from "@coral-xyz/anchor";
import { AnchorProvider, BN, Idl, Program } from "@coral-xyz/anchor";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountInstruction,
  createMint,
  getAssociatedTokenAddressSync,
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
import {
  curveCreatedAt,
  feeUp,
  openingFeeBps,
  OPENING_FEE_WINDOW_SECS,
  txTime,
  waitForChainTime,
} from "./launch-clock";

const SUPPLY = new BN("1000000000000000");
const PLATFORM_RESERVE_BPS = new BN(369);
const CURVE_SUPPLY = 963_100_000_000_000n;
/** The live book's virtual tokens, and the suites' (constraints, rehearsal). */
const V_TOK_LIVE = new BN("1033406300000000");
/** The steep book: pump.fun's whole opening book, scaled by the 3.69% carve, minus what
 *  the curve sells. curve.rs `the_steep_book_rises_about_fifteen_fold_and_lists_continuously`. */
const V_TOK_STEEP = 70_306_300_000_000n;
const V_SOL = new BN(30).mul(new BN(LAMPORTS_PER_SOL));
const RESERVE = new BN(LAMPORTS_PER_SOL).div(new BN(2));
/** curve::continuity_target(30 SOL, V_TOK_LIVE, CURVE_SUPPLY, 0.5 SOL): the constraints suite's target. */
const TARGET_LIVE = new BN(11_544_610_844);
/** curve::continuity_target(30 SOL, V_TOK_STEEP, CURVE_SUPPLY, 0.5 SOL). */
const TARGET_STEEP = 85_470_886_757n;
const FEE_BPS = 100n;
const SHARE_BPS = 5_000n;
/** The blockhash is fetched at the commitment the send is checked at; "processed" for
 *  the one and "confirmed" for the other failed as "Blockhash not found" on a busy validator. */
const CONFIRMED = { commitment: "confirmed", preflightCommitment: "confirmed" } as const;
/** spl-token's sends fetch the blockhash at the connection's own ("processed"), so they
 *  check at that one and wait for "confirmed", which the next send checks against. */
const SETTLED = { commitment: "confirmed", preflightCommitment: "processed" } as const;

const GLOBAL_SEED = Buffer.from("global");
const CURVE_SEED = Buffer.from("curve");
const VAULT_SEED = Buffer.from("vault");

/** Raw `BondingCurve` reads (offsets: frontend/src/lib/launcher/solana/curve/program.ts). */
async function curveState(connection: anchor.web3.Connection, curve: PublicKey) {
  const d = (await connection.getAccountInfo(curve, "processed"))!.data;
  return {
    virtualSol: d.readBigUInt64LE(72),
    virtualTok: d.readBigUInt64LE(80),
    realSol: d.readBigUInt64LE(88),
    realTok: d.readBigUInt64LE(96),
    feeBps: d.readBigUInt64LE(104),
    shareBps: d.readBigUInt64LE(112),
  };
}

const SCALE = 10n ** 18n;
/** The curve's spot price, in lamports per base unit, scaled by 1e18. */
function spot(c: { virtualSol: bigint; realSol: bigint; virtualTok: bigint; realTok: bigint }): bigint {
  return ((c.virtualSol + c.realSol) * SCALE) / (c.virtualTok + c.realTok);
}

describe("the opening fee and the steeper curve (owner, 2026-12-07)", () => {
  anchor.setProvider(anchor.AnchorProvider.env());
  const provider = anchor.getProvider() as AnchorProvider;
  const connection = provider.connection;
  const idl = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, "../target/idl/tegridy_launch.json"), "utf8")
  ) as Idl;
  const program = new Program(idl, provider);
  const deployer = anchor.Wallet.local().payer;
  const globalKey = PublicKey.findProgramAddressSync([GLOBAL_SEED], program.programId)[0];
  const curvePda = (mint: PublicKey) =>
    PublicKey.findProgramAddressSync([CURVE_SEED, mint.toBuffer()], program.programId)[0];
  const vaultPda = (mint: PublicKey) =>
    PublicKey.findProgramAddressSync([VAULT_SEED, mint.toBuffer()], program.programId)[0];
  const lamports = async (k: PublicKey) => BigInt((await connection.getAccountInfo(k, "processed"))?.lamports ?? 0);

  let feeRecipient: PublicKey;
  let saved: { fee: BN; share: BN; vsol: BN; vtok: BN; target: BN; reserve: BN; reserveBps: BN } | null = null;

  const fund = async (to: PublicKey, sol: number) => {
    const sig = await connection.requestAirdrop(to, sol * LAMPORTS_PER_SOL);
    await connection.confirmTransaction({ signature: sig, ...(await connection.getLatestBlockhash()) }, "confirmed");
  };

  /** update_global with every Option named; the twelfth is the virtual tokens. */
  const updateGlobal = (a: {
    fee?: BN; target?: BN; reserve?: BN; vsol?: BN; share?: BN; reserveBps?: BN; vtok?: BN;
  }) =>
    program.methods
      .updateGlobal(
        a.fee ?? null, a.target ?? null, null, null, null, a.reserve ?? null,
        null, null, a.vsol ?? null, a.share ?? null, a.reserveBps ?? null, a.vtok ?? null
      )
      .accountsPartial({ global: globalKey, authority: deployer.publicKey })
      .rpc();

  const launchAccounts = (creator: PublicKey, mint: PublicKey) => ({
    creator,
    global: globalKey,
    mint,
    curve: curvePda(mint),
    curveVault: vaultPda(mint),
    tokenProgram: TOKEN_PROGRAM_ID,
    systemProgram: SystemProgram.programId,
    rent: SYSVAR_RENT_PUBKEY,
    feeRecipient,
    treasuryToken: getAssociatedTokenAddressSync(mint, feeRecipient, true),
    associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
  });

  const tradeAccounts = (trader: PublicKey, creator: PublicKey, mint: PublicKey) => ({
    trader,
    global: globalKey,
    feeRecipient,
    creator,
    mint,
    curve: curvePda(mint),
    curveVault: vaultPda(mint),
    traderTokenAccount: getAssociatedTokenAddressSync(mint, trader),
    tokenProgram: TOKEN_PROGRAM_ID,
    systemProgram: SystemProgram.programId,
  });

  /** A buy of `amount` by `buyer`, who already holds a token account; returns its time. */
  const buy = async (buyer: Keypair, creator: PublicKey, mint: PublicKey, amount: bigint) => {
    const sig = await program.methods
      .buy(new BN(amount.toString()), new BN(0))
      .accountsPartial(tradeAccounts(buyer.publicKey, creator, mint))
      .signers([buyer])
      .rpc(CONFIRMED);
    return txTime(connection, sig);
  };

  const newBuyer = async (mint: PublicKey, sol: number) => {
    const k = Keypair.generate();
    await fund(k.publicKey, sol);
    await provider.sendAndConfirm(
      new Transaction().add(
        createAssociatedTokenAccountInstruction(
          deployer.publicKey, getAssociatedTokenAddressSync(mint, k.publicKey), k.publicKey, mint
        )
      ),
      [],
      CONFIRMED
    );
    return k;
  };

  before(async () => {
    if (!(await connection.getAccountInfo(globalKey))) {
      await program.methods
        .initializeGlobal(
          new BN(FEE_BPS.toString()), new BN(SHARE_BPS.toString()), V_SOL, V_TOK_LIVE, SUPPLY,
          TARGET_LIVE, RESERVE, SystemProgram.programId, SystemProgram.programId, PLATFORM_RESERVE_BPS
        )
        .accountsPartial({
          authority: deployer.publicKey,
          feeRecipient: Keypair.generate().publicKey,
          global: globalKey,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
    }
    const g: any = await (program.account as any).globalConfig.fetch(globalKey);
    saved = {
      fee: g.tradeFeeBps, share: g.creatorFeeShareBps, vsol: g.initialVirtualSol,
      vtok: g.initialVirtualToken, target: g.graduationTargetLamports, reserve: g.migrationReserveLamports,
      reserveBps: g.platformReserveBps,
    };
    feeRecipient = g.feeRecipient;
    // A treasury under its rent floor waives small protocol legs; this one holds plenty.
    await fund(feeRecipient, 2);
    // The live mainnet fee terms, on the live-shaped book the other suites use.
    await updateGlobal({
      fee: new BN(FEE_BPS.toString()), share: new BN(SHARE_BPS.toString()),
      vsol: V_SOL, target: TARGET_LIVE, reserve: RESERVE, reserveBps: PLATFORM_RESERVE_BPS,
      vtok: V_TOK_LIVE,
    });
  });

  after(async () => {
    if (!saved) return;
    await updateGlobal({
      fee: saved.fee, share: saved.share, vsol: saved.vsol, target: saved.target,
      reserve: saved.reserve, reserveBps: saved.reserveBps, vtok: saved.vtok,
    });
  });

  describe("buys in a coin's first minute pay a fee that falls from 50% to 1%", () => {
    const creator = Keypair.generate();
    let mint: PublicKey;
    let opened: bigint | undefined;
    let sniper: Keypair;
    // The later steps run on the coin the first one launched, from its recorded creation time.
    const createdAtOf = (): bigint => {
      assert.isDefined(opened, "the launch above must have recorded the coin's creation time");
      return opened!;
    };

    it("a buy bundled with the launch itself pays 50%: half to the creator, half to the venue", async () => {
      await fund(creator.publicKey, 5);
      mint = await createMint(connection, creator, creator.publicKey, null, 9, undefined, SETTLED);
      sniper = Keypair.generate();
      await fund(sniper.publicKey, 3);
      const sniperAta = getAssociatedTokenAddressSync(mint, sniper.publicKey);

      const create = await program.methods.createLaunch().accountsPartial(launchAccounts(creator.publicKey, mint)).instruction();
      // 1 SOL and 3 lamports: the fee rounds UP (500,000,002 for 500,000,001.5).
      const amount = 1_000_000_003n;
      const snipe = await program.methods
        .buy(new BN(amount.toString()), new BN(0))
        .accountsPartial(tradeAccounts(sniper.publicKey, creator.publicKey, mint))
        .instruction();
      const tx = new Transaction()
        .add(create)
        .add(createAssociatedTokenAccountInstruction(deployer.publicKey, sniperAta, sniper.publicKey, mint))
        .add(snipe);
      tx.feePayer = deployer.publicKey;

      const rent = async (len: number) => BigInt(await connection.getMinimumBalanceForRentExemption(len));
      // The creator pays the curve (187 bytes), its vault and the treasury's coin account.
      const creatorRent = (await rent(187)) + 2n * (await rent(165));
      const [creatorBefore, venueBefore, sniperBefore] = await Promise.all([
        lamports(creator.publicKey), lamports(feeRecipient), lamports(sniper.publicKey),
      ]);
      const sig = await provider.sendAndConfirm(tx, [creator, sniper], CONFIRMED);

      const fee = feeUp(amount, 5_000n);
      assert.equal(fee, 500_000_002n);
      const creatorLeg = (fee * SHARE_BPS) / 10_000n;
      const c = await curveState(connection, curvePda(mint));
      assert.equal(c.realSol, amount - fee, "half of the buy reaches the curve");
      assert.equal((await lamports(sniper.publicKey)) - sniperBefore, -amount, "the sniper paid the buy and nothing else");
      assert.equal((await lamports(feeRecipient)) - venueBefore, fee - creatorLeg, "the venue's half of the fee");
      assert.equal(
        (await lamports(creator.publicKey)) - creatorBefore,
        creatorLeg - creatorRent,
        "the creator's half of the fee, less the rent the launch cost them"
      );
      const at = await curveCreatedAt(connection, curvePda(mint));
      assert.isNotNull(at, "the curve must record when it was created");
      opened = at!;
      assert.equal(opened, await txTime(connection, sig), "created_at is the chain's clock in the launch's slot");
    });

    it("a sell in that minute pays only the plain 1%", async () => {
      const createdAt = createdAtOf();
      const held = BigInt((await connection.getTokenAccountBalance(getAssociatedTokenAddressSync(mint, sniper.publicKey))).value.amount);
      const [creatorBefore, venueBefore, sniperBefore] = await Promise.all([
        lamports(creator.publicKey), lamports(feeRecipient), lamports(sniper.publicKey),
      ]);
      const sig = await program.methods
        .sell(new BN((held / 2n).toString()), new BN(0))
        .accountsPartial(tradeAccounts(sniper.publicKey, creator.publicKey, mint))
        .signers([sniper])
        .rpc(CONFIRMED);
      const at = (await txTime(connection, sig)) - createdAt;
      assert.isBelow(Number(at), OPENING_FEE_WINDOW_SECS, "precondition: inside the opening minute");

      const creatorLeg = (await lamports(creator.publicKey)) - creatorBefore;
      const fee = creatorLeg + (await lamports(feeRecipient)) - venueBefore;
      const gross = (await lamports(sniper.publicKey)) - sniperBefore + fee;
      assert.equal(fee, feeUp(gross, FEE_BPS), "the sell fee is 1% of what the curve paid out");
      assert.equal(creatorLeg, (fee * SHARE_BPS) / 10_000n);
    });

    it("at 30 seconds a buy pays 25.5%", async () => {
      const createdAt = createdAtOf();
      const buyer = await newBuyer(mint, 3);
      await waitForChainTime(connection, createdAt + 30n);
      const [creatorBefore, venueBefore] = await Promise.all([lamports(creator.publicKey), lamports(feeRecipient)]);
      const at = (await buy(buyer, creator.publicKey, mint, BigInt(LAMPORTS_PER_SOL))) - createdAt;
      assert.isAtLeast(Number(at), 30);
      assert.isAtMost(Number(at), 34, "the buy landed too long after 30 s to say anything about it");

      const bps = openingFeeBps(FEE_BPS, createdAt, createdAt + at);
      if (at === 30n) assert.equal(bps, 2_550n);
      const fee = feeUp(BigInt(LAMPORTS_PER_SOL), bps);
      const creatorLeg = (await lamports(creator.publicKey)) - creatorBefore;
      assert.equal(creatorLeg, (fee * SHARE_BPS) / 10_000n, `the creator's half of ${bps} bps`);
      assert.equal((await lamports(feeRecipient)) - venueBefore, fee - creatorLeg, "the venue's half");
    });

    it("from 60 seconds a buy pays the coin's own 1%, while a coin launched now pays 50%", async () => {
      const createdAt = createdAtOf();
      const buyer = await newBuyer(mint, 3);
      await waitForChainTime(connection, createdAt + 60n);
      const [creatorBefore, venueBefore] = await Promise.all([lamports(creator.publicKey), lamports(feeRecipient)]);
      const at = (await buy(buyer, creator.publicKey, mint, BigInt(LAMPORTS_PER_SOL))) - createdAt;
      assert.isAtLeast(Number(at), 60);
      const creatorLeg = (await lamports(creator.publicKey)) - creatorBefore;
      assert.equal(creatorLeg, 5_000_000n, "half of 1% of 1 SOL");
      assert.equal((await lamports(feeRecipient)) - venueBefore, 5_000_000n, "the other half");

      // Each coin's minute runs from its own creation: a coin launched now opens at 50%.
      const creator2 = Keypair.generate();
      await fund(creator2.publicKey, 5);
      const mint2 = await createMint(connection, creator2, creator2.publicKey, null, 9, undefined, SETTLED);
      await program.methods.createLaunch().accountsPartial(launchAccounts(creator2.publicKey, mint2)).signers([creator2]).rpc(CONFIRMED);
      const created2 = (await curveCreatedAt(connection, curvePda(mint2)))!;
      const buyer2 = await newBuyer(mint2, 3);
      const venue2 = await lamports(feeRecipient);
      const at2 = (await buy(buyer2, creator2.publicKey, mint2, BigInt(LAMPORTS_PER_SOL))) - created2;
      assert.isBelow(Number(at2), 20, "precondition: early in the second coin's minute");
      const fee2 = feeUp(BigInt(LAMPORTS_PER_SOL), openingFeeBps(FEE_BPS, created2, created2 + at2));
      assert.isAtLeast(Number(fee2), 0.33 * LAMPORTS_PER_SOL);
      assert.equal((await lamports(feeRecipient)) - venue2, fee2 - (fee2 * SHARE_BPS) / 10_000n);
    });
  });

  describe("the steeper curve: about 15x from the first buy to graduation", () => {
    const refusedWith = async (p: Promise<unknown>, code: string) => {
      try {
        await p;
      } catch (e) {
        assert.include(String(e), code);
        return;
      }
      assert.fail(`update_global was accepted; it should have been refused with ${code}`);
    };

    it("update_global refuses zero virtual tokens, and the steep shape without its own target", async () => {
      await refusedWith(updateGlobal({ vtok: new BN(0) }), "InvalidParameter");
      // The live 11.5 SOL target on the steep shape would list far below the curve's last price.
      await refusedWith(updateGlobal({ vtok: new BN(V_TOK_STEEP.toString()) }), "GraduationPriceGap");
      const g: any = await (program.account as any).globalConfig.fetch(globalKey);
      assert.equal(g.initialVirtualToken.toString(), V_TOK_LIVE.toString(), "nothing was stored");
    });

    it("update_global sets the virtual tokens, and a new coin's price rises about 15x", async () => {
      await updateGlobal({
        vsol: V_SOL, reserve: RESERVE, target: new BN(TARGET_STEEP.toString()),
        vtok: new BN(V_TOK_STEEP.toString()),
      });
      const g: any = await (program.account as any).globalConfig.fetch(globalKey);
      assert.equal(g.initialVirtualToken.toString(), V_TOK_STEEP.toString(), "the settings take the steep shape");

      const creator = Keypair.generate();
      await fund(creator.publicKey, 5);
      const mint = await createMint(connection, creator, creator.publicKey, null, 9, undefined, SETTLED);
      await program.methods.createLaunch().accountsPartial(launchAccounts(creator.publicKey, mint)).signers([creator]).rpc();
      const curve = curvePda(mint);
      const open = await curveState(connection, curve);
      assert.equal(open.virtualTok, V_TOK_STEEP, "a new coin opens on the steep book");
      assert.equal(open.realTok, CURVE_SUPPLY);
      const createdAt = (await curveCreatedAt(connection, curve))!;

      // Past the opening minute, so every buy below pays the plain 1%.
      const buyer = await newBuyer(mint, 200);
      await waitForChainTime(connection, createdAt + 60n);

      // The first buy: 1 SOL buys 3.30% of the supply at 1% (curve.rs quote_buy).
      const ata = getAssociatedTokenAddressSync(mint, buyer.publicKey);
      await buy(buyer, creator.publicKey, mint, BigInt(LAMPORTS_PER_SOL));
      const first = BigInt((await connection.getTokenAccountBalance(ata)).value.amount);
      assert.equal(first, 33_012_979_574_056n);

      // Halfway: 42.57 SOL raised, ((30 + 42.57) / 30)^2 = 5.85x.
      await buy(buyer, creator.publicKey, mint, 42n * BigInt(LAMPORTS_PER_SOL));
      const mid = await curveState(connection, curve);

      // To graduation: the buy is capped at target + reserve, the rest never leaves the wallet.
      await buy(buyer, creator.publicKey, mint, 100n * BigInt(LAMPORTS_PER_SOL));
      const end = await curveState(connection, curve);
      assert.equal(end.realSol, TARGET_STEEP + BigInt(RESERVE.toString()), "the curve is full");

      const rise = (spot(end) * 10_000n) / spot(open);
      const midRise = (spot(mid) * 10_000n) / spot(open);
      // ((Vs + T + R) / Vs)^2 = 14.94x for this suite's 0.5 SOL reserve; 14.72x at mainnet's 0.05 SOL.
      assert.isAtLeast(Number(rise), 149_000, `the price rose ${Number(rise) / 10_000}x`);
      assert.isAtMost(Number(rise), 149_500);
      assert.isAtLeast(Number(midRise), 58_000, `halfway the price is ${Number(midRise) / 10_000}x`);
      assert.isAtMost(Number(midRise), 59_000);

      // The pool lists where the curve ends: target SOL against every unsold coin.
      const pool = (TARGET_STEEP * SCALE) / end.realTok;
      const gap = Number((pool * 10_000n) / spot(end));
      assert.isAtLeast(gap, 9_500, "the pool would list more than 5% under the curve's last price");
      assert.isAtMost(gap, 10_500);
      // About 76% of the supply sold; the pool gets the other 20% (3.69% went to the treasury).
      const soldBps = Number(((CURVE_SUPPLY - end.realTok) * 10_000n) / 1_000_000_000_000_000n);
      assert.isAtLeast(soldBps, 7_500);
      assert.isAtMost(soldBps, 7_800);
    });
  });
});
