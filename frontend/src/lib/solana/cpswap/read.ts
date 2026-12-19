import { PublicKey } from '@solana/web3.js';
import {
  readDeployment,
  clipDetail,
  type CurveRpc,
  type Deployment,
  type Read,
} from '../../launcher/solana/curve/read';
import {
  LIVE_PROGRAM_ID,
  DEFAULT_AMM_CONFIG_INDEX,
  deriveAmmConfig,
  derivePool,
  publicTierConfig,
  deriveVault,
  decodeAmmConfig,
  decodePoolState,
  sortMints,
  swapEnabled,
  isCreatorFeeOnInput,
  type AmmConfigView,
  type PoolStateView,
} from './program';
import {
  swapBaseInput,
  vaultAmountWithoutFee,
  lpTokensToTradingTokens,
  type SwapResult,
} from './math';
import { poolFee, type TransferFee } from '../lp/transferFee';
import {
  applyExactIn,
  clockSlotOf,
  referenceReadOf,
  roomAt,
  ruleApplies,
  signerOf,
  type FairPrice,
  type ReferenceRead,
} from './fairPrice';

/**
 * Reads for the venue's own AMM, and the quote built on top of them.
 *
 * REUSED, NOT REBUILT: the account-fetch seam, the `Read` result shape and
 * `readDeployment` all come from the bonding-curve client
 * (`lib/launcher/solana/curve/read.ts`). `readDeployment` is already generic
 * over a program id, and it is the only function in the repo that gets the
 * closed-program case right — a closed upgradeable program's stub stays
 * executable-flagged, so `getAccountInfo` alone reports a SPENT id as deployed.
 * A second implementation of that check would be a second chance to get it
 * wrong.
 *
 * ⚠️ POOLS CANNOT BE ENUMERATED FROM THE BROWSER. `getProgramAccounts` is
 * deliberately absent from the `/api/solrpc` allowlist as an unbounded scan, so
 * there is no "list every pool" call available here. Every pool this client
 * knows about is one whose PAIR a caller named — the address is derived, then
 * read. Any list built on this is a CURATED list and the surface has to say so.
 */

export type { Deployment, Read };

/**
 * A pool read has one outcome the generic `Read` cannot express: an account
 * EXISTS at the derived address and is not a pool. That is neither an outage
 * nor an absence, and folding it into either would either invent a connection
 * problem or claim the pair has no pool when something is sitting on its
 * address.
 */
export type PoolRead<T> = Read<T> | { kind: 'not-a-pool'; address: string };

/** The account-reader shape. Named for its role rather than its origin. */
export type AccountRpc = CurveRpc;

/** SPL token account: mint(32) owner(32) amount(u64 LE @64). Same for Token-2022. */
const TOKEN_ACCOUNT_AMOUNT_OFFSET = 64;
const TOKEN_ACCOUNT_MIN_LEN = 72;

function decodeTokenAccountAmount(data: Uint8Array): bigint | null {
  if (data.length < TOKEN_ACCOUNT_MIN_LEN) return null;
  return new DataView(data.buffer, data.byteOffset, data.byteLength)
    .getBigUint64(TOKEN_ACCOUNT_AMOUNT_OFFSET, true);
}

async function fetchAccount(rpc: AccountRpc, address: PublicKey): Promise<Read<Uint8Array>> {
  const r = await fetchOwned(rpc, address);
  return r.kind === 'ok' ? { kind: 'ok', value: r.value.data } : r;
}

/**
 * The same read, keeping the account's OWNER. Bytes alone prove nothing: anyone can
 * create an account whose data starts with the right discriminator under their own
 * program, so a pool or vault read that matters must check who owns it.
 */
async function fetchOwned(
  rpc: AccountRpc,
  address: PublicKey,
): Promise<Read<{ data: Uint8Array; owner: PublicKey }>> {
  try {
    const acc = await rpc.getAccountInfo(address);
    if (!acc) return { kind: 'absent' };
    return { kind: 'ok', value: { data: acc.data, owner: acc.owner } };
  } catch (e) {
    return { kind: 'unreadable', detail: clipDetail(e) };
  }
}

/**
 * Is the venue standing at all?
 *
 * Three separable answers, and a surface must not collapse them: no program id
 * configured (nothing has been deployed since the 2026-08-13 close), an id that
 * is configured but whose program is absent/closed, and a live program whose
 * AmmConfig has never been created — the state that made `migrate_to_amm` fail
 * `AmmNotConfigured` for the entire life of the previous deployment.
 */
export type VenueStatus =
  | { kind: 'no-program-id' }
  | { kind: 'program'; deployment: Exclude<Deployment, { kind: 'deployed' }> }
  | { kind: 'no-config'; programId: string }
  | { kind: 'live'; programId: string; config: AmmConfigView; publicTier: PublicTierRead }
  | { kind: 'unreadable'; detail: string };

/** The public fee tier (PUBLIC_TIER_INDEX), read beside the launch tier when a page asks for it. */
export type PublicTierRead =
  | { kind: 'ok'; config: AmmConfigView }
  | { kind: 'absent' }
  | { kind: 'unreadable'; detail: string }
  | { kind: 'not-asked' };

async function readTier(rpc: AccountRpc, address: PublicKey): Promise<PublicTierRead> {
  const raw = await fetchAccount(rpc, address);
  if (raw.kind === 'absent') return { kind: 'absent' };
  if (raw.kind === 'unreadable') return raw;
  if (raw.kind !== 'ok') return { kind: 'unreadable', detail: 'the public tier account could not be decoded' };
  const config = decodeAmmConfig(address.toBase58(), raw.value);
  return config ? { kind: 'ok', config } : { kind: 'unreadable', detail: 'an account exists at the public tier address but does not decode as one' };
}

export async function readVenue(
  rpc: AccountRpc,
  programId: PublicKey | null = LIVE_PROGRAM_ID,
  configIndex: number = DEFAULT_AMM_CONFIG_INDEX,
  opts: { publicTier?: boolean } = {},
): Promise<VenueStatus> {
  if (!programId) return { kind: 'no-program-id' };

  // One round (island answer forty §6 B: the add form's wait is depth, not weight). The program,
  // its ProgramData and the fee tier all follow from the program id, so they are asked together;
  // the answers are taken in the order they always were, and a program that is not deployed still
  // stops the read before any tier is said.
  const configAddress = deriveAmmConfig(programId, configIndex);
  // Asked for, the public tier is read alongside, not after: one more account, no more waiting.
  // Asked in the order they always were: the program and its ProgramData, then the tiers.
  const deploymentRead = readDeployment(rpc, programId, { programData: 'alongside' });
  const configRead = fetchAccount(rpc, configAddress);
  const tierRead = opts.publicTier ? readTier(rpc, publicTierConfig(programId)) : Promise.resolve<PublicTierRead>({ kind: 'not-asked' });
  // The deployment's answer is waited for first: one that ends the read is said at once, never held for a
  // tier it will not use (the train's review, #1422). A tier read that then fails is not left unheard.
  configRead.catch(() => undefined);
  tierRead.catch(() => undefined);
  const deployment = await deploymentRead;
  if (deployment.kind === 'unreadable') return { kind: 'unreadable', detail: deployment.detail };
  if (deployment.kind !== 'deployed') return { kind: 'program', deployment };
  const [rawAlongside, tierAlongside] = await Promise.all([configRead, tierRead]);
  // A fee tier missing when asked alongside may predate its own create_amm_config (made between the reads): it is
  // asked again after the deployment's answer, and only that absence is said (the train's second review, #1422).
  // A tier that is there is used as it came, as before: one round when the venue is set up.
  const [raw, publicTier] = await Promise.all([
    rawAlongside.kind === 'absent' ? fetchAccount(rpc, configAddress) : rawAlongside,
    tierAlongside.kind === 'absent' ? readTier(rpc, publicTierConfig(programId)) : tierAlongside,
  ]);

  if (raw.kind === 'unreadable') return { kind: 'unreadable', detail: raw.detail };
  // An absent AmmConfig is NOT an outage — it is the operator's `create_amm_config`
  // step not having run. Naming it precisely is the difference between "come back
  // later" and "one instruction is missing".
  if (raw.kind === 'absent') return { kind: 'no-config', programId: programId.toBase58() };
  if (raw.kind !== 'ok') {
    return { kind: 'unreadable', detail: 'the AmmConfig account could not be decoded' };
  }

  const config = decodeAmmConfig(configAddress.toBase58(), raw.value);
  if (!config) {
    return { kind: 'unreadable', detail: 'an account exists at the AmmConfig address but does not decode as one' };
  }
  return { kind: 'live', programId: programId.toBase58(), config, publicTier };
}

export interface PoolSnapshot {
  pool: PoolStateView;
  /** Raw vault balances, straight off the token accounts. */
  vault0Amount: bigint;
  vault1Amount: bigint;
  /**
   * Vault balances MINUS accrued protocol/fund/creator fees — the reserves the
   * curve actually trades against. Quoting off the raw balance overstates
   * liquidity and returns a price the program will not honour.
   */
  reserve0: bigint;
  reserve1: bigint;
  /**
   * The fair price reference's reserves, read with the pool (fairPrice.ts). Present only when
   * the pool names a reference and the reader read it; absent there, a tier with the rule on
   * gets no quote.
   */
  reference?: ReferenceRead;
}

const CLOCK_SYSVAR = new PublicKey('SysvarC1ock11111111111111111111111111111111');

/** The pool's reference (its pool and two vaults) and the clock's slot, read together. */
async function readReference(rpc: AccountRpc, pool: PoolStateView): Promise<ReferenceRead | undefined> {
  const named = pool.fairPrice;
  if (!named) return undefined;
  const r = named.reference;
  const [p, v0, v1, clock] = await Promise.all(
    [r.pool, r.vault0, r.vault1, CLOCK_SYSVAR.toBase58()].map((k) => fetchOwned(rpc, new PublicKey(k))),
  );
  const reads = [p!, v0!, v1!, clock!];
  const failed = reads.find((x) => x.kind === 'unreadable');
  if (failed && failed.kind === 'unreadable') return { kind: 'unread', detail: failed.detail };
  const account = (x: (typeof reads)[number]) => (x.kind === 'ok' ? { owner: x.value.owner.toBase58(), data: x.value.data } : null);
  return referenceReadOf(pool, r, { pool: account(p!), vault0: account(v0!), vault1: account(v1!) }, clockSlotOf(account(clock!)));
}

/**
 * Read the pool for a pair, if one exists.
 *
 * The caller may name the mints in either order; the program requires
 * `token_0 < token_1` by raw bytes, so they are sorted before derivation.
 */
export async function readPoolForPair(
  rpc: AccountRpc,
  programId: PublicKey,
  configAddress: PublicKey,
  mintA: PublicKey,
  mintB: PublicKey,
): Promise<PoolRead<PoolSnapshot>> {
  const { token0, token1 } = sortMints(mintA, mintB);
  const poolAddress = derivePool(programId, configAddress, token0, token1);
  return readPoolAt(rpc, programId, poolAddress);
}

/**
 * Read the pool at a KNOWN address — for a launch, the address the launch program
 * recorded on its curve, never the standard derivation above (which anyone can
 * occupy first, since pool creation is permissionless).
 *
 * The account must be OWNED by `programId` and decode as a pool; otherwise it is
 * `not-a-pool`. The two vaults must be owned by the token program the pool names.
 */
export async function readPoolAt(
  rpc: AccountRpc,
  programId: PublicKey,
  poolAddress: PublicKey,
): Promise<PoolRead<PoolSnapshot>> {
  const raw = await fetchOwned(rpc, poolAddress);
  if (raw.kind !== 'ok') return raw;
  if (!raw.value.owner.equals(programId)) return { kind: 'not-a-pool', address: poolAddress.toBase58() };
  const pool = decodePoolState(poolAddress.toBase58(), raw.value.data);
  if (!pool) return { kind: 'not-a-pool', address: poolAddress.toBase58() };

  // Vault balances come from the pool's own recorded vault addresses, not from
  // a re-derivation — if the two ever disagree, the account is what pays out.
  const [v0, v1] = await Promise.all([
    fetchOwned(rpc, new PublicKey(pool.token0Vault)),
    fetchOwned(rpc, new PublicKey(pool.token1Vault)),
  ]);
  if (v0.kind !== 'ok') return v0;
  if (v1.kind !== 'ok') return v1;
  if (v0.value.owner.toBase58() !== pool.token0Program || v1.value.owner.toBase58() !== pool.token1Program) {
    return { kind: 'unreadable', detail: 'the pool’s own account for one of its coins is not owned by the token program the pool names' };
  }

  const vault0Amount = decodeTokenAccountAmount(v0.value.data);
  const vault1Amount = decodeTokenAccountAmount(v1.value.data);
  if (vault0Amount === null || vault1Amount === null) {
    return { kind: 'unreadable', detail: 'the pool’s own account for one of its coins did not decode as a token account' };
  }

  const reserve0 = vaultAmountWithoutFee(
    vault0Amount, pool.protocolFeesToken0, pool.fundFeesToken0, pool.creatorFeesToken0,
  );
  const reserve1 = vaultAmountWithoutFee(
    vault1Amount, pool.protocolFeesToken1, pool.fundFeesToken1, pool.creatorFeesToken1,
  );
  if (reserve0 === null || reserve1 === null) {
    // The program's own `InsufficientVault`. Refuse rather than quote a pool
    // whose books do not balance.
    return { kind: 'unreadable', detail: 'the fees the pool owes are more than it holds of a coin' };
  }

  // A pool naming a fair price reference: its three accounts and the clock, read only then.
  const reference = await readReference(rpc, pool);
  return { kind: 'ok', value: { pool, vault0Amount, vault1Amount, reserve0, reserve1, ...(reference ? { reference } : {}) } };
}

/** Derive the vault addresses for a pool without reading it (create-pool preflight). */
export function poolVaultAddresses(programId: PublicKey, pool: PublicKey, token0: PublicKey, token1: PublicKey) {
  return {
    vault0: deriveVault(programId, pool, token0),
    vault1: deriveVault(programId, pool, token1),
  };
}

export interface OwnPoolQuote {
  /** The pool this quote is against. */
  poolAddress: string;
  /**
   * Raw output that reaches the trader: the pool's payout less the output side's transfer
   * fee, when `fees` named one. With no fees given, the pool's payout as it is.
   */
  outAmount: bigint;
  /**
   * What each side's transfer fee keeps back: of what the trader sends (`input`, before the
   * pool sees it) and of what the pool pays out (`output`). Both 0 with no fee; absent
   * only on a hand-built quote, which then has none.
   */
  transferFees?: { input: bigint; output: bigint };
  /** The full fee breakdown, so the surface can show where each part went. */
  result: SwapResult;
  /** Reserves used, for a price-impact read the caller can compute honestly. */
  reserveIn: bigint;
  reserveOut: bigint;
  /** Price impact as a fraction (0.01 = 1%), derived from the reserves. */
  priceImpact: number;
  /** Where `result.creatorFee` is taken: from the input (on top of it) or off the output. */
  creatorFeeOnInput: boolean;
  /**
   * Present only when the fair price rule applied (fairPrice.ts): what it kept in the pool of
   * the curve's payout (`result` is already net of it), and the token-1 flow the pool's
   * window can still take after this swap.
   */
  fairPrice?: { kept: bigint; roomAfter: bigint };
}

/**
 * A quote, or why there is none. `none`: the program refuses for a reason callers already
 * word (swaps off, not open, the sum). The other three are the fair price rule's: the
 * window has no room for this swap (6023; `room` is the token-1 flow it can still take),
 * the reference went unread by the network, or it reads as no pool of its venue (6022).
 */
export type OwnPoolAnswer =
  | { kind: 'quote'; quote: OwnPoolQuote }
  | { kind: 'none' }
  | { kind: 'fair-price-limit'; room: bigint }
  | { kind: 'fair-price-unread' }
  | { kind: 'fair-price-unreadable' };

const NONE: OwnPoolAnswer = { kind: 'none' };

/**
 * Quote a swap against one of our pools, using the program's own maths.
 *
 * Returns null — never a fabricated number — when the program would refuse:
 * a swap-disabled pool, a pool not yet open, an unpriceable creator-fee mode,
 * arithmetic the program aborts on, or the fair price rule (`quoteOwnPoolOrWhy` says which).
 *
 * `fees` is each side's transfer fee, token0 first (lp/transferFee.ts). swap_base_input.rs
 * prices only what REACHES the input vault (the amount less its fee, which must be above
 * 0), and holds the minimum to what reaches the trader (the payout less its fee, which
 * must be above 0). Leaving it out quotes a pool with no fee on either side.
 *
 * `payer` is the swap's signer (base58), for a caller that may be the tier's keeper (the price
 * robot): the fair price rule's mode 1 leaves that keeper's swap to the curve alone, mode 2 does
 * not (fairPrice.ts `signerOf`). Left out, the signer is anyone but the keeper, as the site's
 * user always is.
 */
export function quoteOwnPool(
  snapshot: PoolSnapshot,
  config: Pick<AmmConfigView, 'tradeFeeRate' | 'protocolFeeRate' | 'fundFeeRate' | 'creatorFeeRate' | 'fairPrice' | 'keeper'>,
  inputMint: string,
  amountIn: bigint,
  nowSecs: number = Math.floor(Date.now() / 1000),
  fees: readonly [TransferFee | null, TransferFee | null] = [null, null],
  payer?: string,
): OwnPoolQuote | null {
  const answer = quoteOwnPoolOrWhy(snapshot, config, inputMint, amountIn, nowSecs, fees, payer);
  return answer.kind === 'quote' ? answer.quote : null;
}

/**
 * `quoteOwnPool`, saying why when there is no quote. With the tier's fair price rule on and
 * a reference named, for this signer (fairPrice.ts `ruleApplies`: in mode 1 not the tier's
 * keeper, which `payer` may be; the site's user never is), the payout is capped at the
 * reference's price and the swap's token-1 flow must fit the pool's window at the slot the
 * reference was read at; otherwise it is the curve's alone.
 */
export function quoteOwnPoolOrWhy(
  snapshot: PoolSnapshot,
  config: Pick<AmmConfigView, 'tradeFeeRate' | 'protocolFeeRate' | 'fundFeeRate' | 'creatorFeeRate' | 'fairPrice' | 'keeper'>,
  inputMint: string,
  amountIn: bigint,
  nowSecs: number = Math.floor(Date.now() / 1000),
  fees: readonly [TransferFee | null, TransferFee | null] = [null, null],
  payer?: string,
): OwnPoolAnswer {
  const { pool } = snapshot;
  if (!swapEnabled(pool)) return NONE;
  if (BigInt(nowSecs) < pool.openTime) return NONE;

  const inputIsToken0 = inputMint === pool.token0Mint;
  if (!inputIsToken0 && inputMint !== pool.token1Mint) return NONE;

  const feeOnInput = isCreatorFeeOnInput(pool.creatorFeeOn, inputIsToken0);
  if (feeOnInput === null) return NONE;

  const reserveIn = inputIsToken0 ? snapshot.reserve0 : snapshot.reserve1;
  const reserveOut = inputIsToken0 ? snapshot.reserve1 : snapshot.reserve0;
  const feeIn = inputIsToken0 ? fees[0] : fees[1];
  const feeOut = inputIsToken0 ? fees[1] : fees[0];

  // What reaches the input vault (swap_base_input.rs `actual_amount_in`). The program
  // refuses 0 here, and 0 reaching the trader below: a quote of 0 out is what every
  // caller already refuses, so a fee is no new case.
  const inputFee = poolFee(feeIn, amountIn);
  const actualIn = amountIn - inputFee;

  const result = swapBaseInput({
    inputAmount: actualIn,
    inputVaultAmount: reserveIn,
    outputVaultAmount: reserveOut,
    tradeFeeRate: config.tradeFeeRate,
    // `adjust_creator_fee_rate`: the pool can switch the creator fee off
    // regardless of what the config says.
    creatorFeeRate: pool.enableCreatorFee ? config.creatorFeeRate : 0n,
    protocolFeeRate: config.protocolFeeRate,
    fundFeeRate: config.fundFeeRate,
    isCreatorFeeOnInput: feeOnInput,
  });
  if (!result) return NONE;

  // The fair price rule (swap_base_input.rs runs it on the curve's result, before the output
  // coin's transfer fee): what it would pay over the reference's price stays in the pool.
  let paid = result;
  let fairPrice: OwnPoolQuote['fairPrice'];
  if (ruleApplies(config.fairPrice, pool, signerOf(config, payer)) && config.fairPrice && pool.fairPrice) {
    const read = snapshot.reference;
    if (!read || read.kind === 'unread') return { kind: 'fair-price-unread' };
    if (read.kind === 'unreadable') return { kind: 'fair-price-unreadable' };
    const rule: FairPrice = {
      tier: config.fairPrice,
      reference: pool.fairPrice.reference,
      windowStart: pool.fairPrice.windowStart,
      windowFlow: pool.fairPrice.windowFlow,
      reserve0: read.reserve0,
      reserve1: read.reserve1,
    };
    // An unread clock: the counted window is taken as still running, which only shows less room.
    const slot = read.slot ?? rule.windowStart;
    const applied = applyExactIn(rule, inputIsToken0, actualIn, result.outputAmount, slot);
    if (applied.kind === 'limit') return { kind: 'fair-price-limit', room: roomAt(rule, slot) };
    const kept = result.outputAmount - applied.out;
    if (kept > 0n) paid = { ...result, outputAmount: applied.out, newOutputVaultAmount: result.newOutputVaultAmount + kept };
    const flow = inputIsToken0 ? applied.out : actualIn;
    const room = roomAt(rule, slot);
    fairPrice = { kept, roomAfter: room > flow ? room - flow : 0n };
  }

  // What reaches the trader (`amount_received`).
  const outputFee = poolFee(feeOut, paid.outputAmount);
  const received = paid.outputAmount - outputFee;

  // Impact against the mid price the pool was at BEFORE the trade, on what the pool
  // itself takes in and pays out (a transfer fee is no part of the pool's price). Computed
  // in floating point deliberately — it is a display number, and every number that
  // rides the transaction stayed BigInt above.
  const spotOut = Number(reserveOut) / Number(reserveIn) * Number(actualIn);
  const priceImpact = spotOut > 0 ? Math.max(0, (spotOut - Number(paid.outputAmount)) / spotOut) : 0;

  return {
    kind: 'quote',
    quote: {
      poolAddress: pool.address,
      outAmount: received,
      transferFees: { input: inputFee, output: outputFee },
      result: paid,
      reserveIn,
      reserveOut,
      priceImpact,
      creatorFeeOnInput: feeOnInput,
      ...(fairPrice ? { fairPrice } : {}),
    },
  };
}

/**
 * What burning `lpAmount` pays out — `withdraw.rs`, which values the position
 * against `vault_amount_without_fee` (NOT the raw vault balance) and rounds
 * DOWN. Using the raw balance here would quote an LP the accrued protocol and
 * creator fees as if they were theirs to withdraw.
 */
export function lpWithdrawValue(
  snapshot: PoolSnapshot,
  lpAmount: bigint,
): { token0Amount: bigint; token1Amount: bigint; sharePct: number } | null {
  if (snapshot.pool.lpSupply === 0n || lpAmount <= 0n) return null;
  const r = lpTokensToTradingTokens(
    lpAmount, snapshot.pool.lpSupply, snapshot.reserve0, snapshot.reserve1, 'floor',
  );
  if (!r) return null;
  return {
    token0Amount: r.token0Amount,
    token1Amount: r.token1Amount,
    sharePct: Number(lpAmount) / Number(snapshot.pool.lpSupply) * 100,
  };
}

/**
 * What minting `lpAmount` COSTS — `deposit.rs`, same reserves but rounding UP,
 * so the pool is never short-changed. The asymmetry with the withdraw path is
 * the program's, and quoting a deposit with the withdraw rounding would
 * under-quote every deposit by up to one unit a side.
 */
export function lpDepositCost(
  snapshot: PoolSnapshot,
  lpAmount: bigint,
): { token0Amount: bigint; token1Amount: bigint } | null {
  if (snapshot.pool.lpSupply === 0n || lpAmount <= 0n) return null;
  const r = lpTokensToTradingTokens(
    lpAmount, snapshot.pool.lpSupply, snapshot.reserve0, snapshot.reserve1, 'ceiling',
  );
  return r ? { token0Amount: r.token0Amount, token1Amount: r.token1Amount } : null;
}
