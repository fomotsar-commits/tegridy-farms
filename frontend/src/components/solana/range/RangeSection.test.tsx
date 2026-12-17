import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, cleanup, render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { PublicKey } from '@solana/web3.js';
import * as validate from '../../../lib/launchMetadata/validate.js';
import { BAYLA_MINT, EXTENSION, TOKEN_PROGRAM, WSOL_MINT, type MintFacts, type TokenSafety } from '../../../lib/solana/lp/tokenSafety';
import { POOL_STATUS_BIT, decodeAmmConfig, decodePersonalPosition, decodePoolState, sortMints, type AmmConfigView } from '../../../lib/solana/clmm/program';
import { getTickAtSqrtPrice } from '../../../lib/solana/clmm/math';
import { encodeAmmConfig, encodePool, encodePosition, type RewardFields } from '../../../lib/solana/clmm/encode.fixture';
import type { MintFreeze, RangePool, Read, WalletPosition, WalletPositionsRead } from '../../../lib/solana/clmm/read';
import type { CurveWriteConfig, Prepared, RangeWriteApi } from '../curve/ports';
import { PLATFORM_TREASURY_VAULT } from '../../../lib/launcher/solana/curve/program';
import { WORKSHOP_WALLET } from '../../../lib/launcher/solana/write/plant';
import { RangeInner, type RangeReaders } from './RangeSection';
import { ownPoolPrograms } from '../../../lib/solana/lp/ownPools';
import { RANGE_PROGRAM_ADDRESS } from '../../../lib/solana/clmm/programId';
import { PROGRAM_ID as LAUNCH_PROGRAM_ID } from '../../../lib/launcher/solana/curve/program';
import type { OutsidePrice } from '../../../lib/solana/lp/outsidePrice';
import { LIVE_PROGRAM_ID } from '../../../lib/solana/cpswap/program';
import { depositFrom, pairOf, planFromCeiling, presetRange } from '../../../lib/solana/clmm/rangeMath';
import { PAUSED_TEXT, bothAmounts, withTokenLabel } from './rangeText';
import { RANGE_RISK_SHORT } from './RangeRisks';
import { prepared } from '../curve/fakeWriteApi.fixture';
import { BRAINLET_QUOTE, SOL_QUOTE, USDC_QUOTE, type QuoteCoin } from '../../../lib/solana/lp/quotes';
import type { RangeSummary } from '../../../lib/launcher/solana/write/types';

/**
 * The Range tab as a visitor meets it, on fake reads (web3's address derivation cannot run
 * under jsdom, so the views are decoded from the program's own byte layout here) and a fake
 * write API that records what Review asked it to build.
 */

const wallet = vi.hoisted(() => ({ publicKey: null as null | PublicKey, signTransaction: undefined as undefined | (() => Promise<never>), connecting: false, wallet: null }));
vi.mock('@solana/wallet-adapter-react', () => ({ useWallet: () => wallet, useConnection: () => ({ connection: { rpcEndpoint: 'fake' } }) }));
vi.mock('../SolanaConnectButton', () => ({ SolanaConnectButton: () => <button type="button">Connect Solana Wallet</button> }));
// A wallet that advertises version 1 transactions (Phantom does) when `v1.on`.
const v1 = vi.hoisted(() => ({ on: false }));
vi.mock('../../../lib/solana/v1Signer', () => ({ v1SignerOf: () => (v1.on ? async (bytes: Uint8Array) => bytes : null) }));

const key = (n: number) => new PublicKey(new Uint8Array(32).fill(n));
const PROG = key(1);
const ME = key(2);
const CONFIG = key(3);
const POOL = key(4);
const { token0: M0, token1: M1 } = sortMints(new PublicKey(BAYLA_MINT), new PublicKey(WSOL_MINT));
const BAYLA_IS_0 = M0.toBase58() === BAYLA_MINT;

/** sqrt(price) as Q64.64 for 0.0003 SOL per BAYLA, in the pool's own order. */
function sqrtAt(num: bigint, den: bigint): bigint {
  const [n0, d0] = BAYLA_IS_0 ? [num, den] : [den, num];
  const [dec0, dec1] = BAYLA_IS_0 ? [6, 9] : [9, 6];
  const n = (n0 * 10n ** BigInt(dec1)) << 128n;
  const d = d0 * 10n ** BigInt(dec0);
  let x = 1n << 100n;
  for (let i = 0; i < 200; i++) x = (x + n / d / x) >> 1n;
  while (x * x > n / d) x -= 1n;
  return x;
}
const SQRT = sqrtAt(3n, 10_000n);
const TICK = getTickAtSqrtPrice(SQRT);

/** The agreed island split by default (owner, 2026-10-20): of each fee, 10.4% to the vault and 5.6% to the Workshop. */
function tier(rates: Partial<{ tradeFeeRate: number; protocolFeeRate: number; fundFeeRate: number; owner: PublicKey; fundOwner: PublicKey }> = {}): AmmConfigView {
  return decodeAmmConfig(
    CONFIG.toBase58(),
    encodeAmmConfig({ index: 0, tradeFeeRate: 10_000, protocolFeeRate: 104_000, fundFeeRate: 56_000, tickSpacing: 120, owner: PLATFORM_TREASURY_VAULT, fundOwner: WORKSHOP_WALLET, ...rates }),
  )!;
}

function poolOn(config: AmmConfigView, o: { status?: number; rewards?: RewardFields[] } = {}): RangePool {
  const data = encodePool({
    ammConfig: CONFIG, mint0: M0, mint1: M1, vault0: key(5), vault1: key(6), observation: key(7),
    decimals0: BAYLA_IS_0 ? 6 : 9, decimals1: BAYLA_IS_0 ? 9 : 6, tickSpacing: 120, liquidity: 10n ** 12n, sqrtPriceX64: SQRT, tickCurrent: TICK,
    status: o.status, rewards: o.rewards,
  });
  return { pool: decodePoolState(POOL.toBase58(), data)!, config };
}

function positionOf(o: { n: number; lower: number; upper: number; status: WalletPosition['status']; fees: WalletPosition['fees']; liquidity?: bigint; nftProgram?: WalletPosition['nftProgram']; rewards?: WalletPosition['rewards']; chainTime?: bigint | null }, rp: RangePool): WalletPosition {
  const nft = key(40 + o.n);
  const position = decodePersonalPosition(key(60 + o.n).toBase58(), encodePosition({ nftMint: nft, pool: POOL, tickLower: o.lower, tickUpper: o.upper, liquidity: o.liquidity ?? 10n ** 9n }))!;
  return { position, nftAccount: key(80 + o.n).toBase58(), nftProgram: o.nftProgram ?? 'token-2022', pool: rp.pool, config: rp.config, status: o.status, amounts: { amount0: 1_000_000n, amount1: 2_000_000_000n }, fees: o.fees, rewards: o.rewards === undefined ? [] : o.rewards, chainTime: o.chainTime ?? null };
}

const cfg: CurveWriteConfig = { programId: key(9), cpSwapProgram: key(10), cluster: 'localnet' } as CurveWriteConfig;
const refused: Prepared = { ok: false, outcome: { status: 'not-sent', stage: 'build', message: 'The fake builder built nothing.' } };

function fakeApi(): RangeWriteApi {
  return {
    rangeWriteConfig: vi.fn(() => cfg),
    prepareRangeOpen: vi.fn(async () => refused),
    prepareRangeCreate: vi.fn(async () => refused),
    prepareRangeRemove: vi.fn(async () => refused),
    prepareRangeClose: vi.fn(async () => refused),
    submitPrepared: vi.fn(),
    recheckOutcome: vi.fn(),
    explorerTxUrl: vi.fn((sig: string) => `https://explorer.test/tx/${sig}`),
    meta: { displaySafe: validate.displaySafe },
  };
}

/** Jupiter's price for BAYLA by default: the pool's own, 0.0003 SOL. */
const MARKET_AGREES: OutsidePrice = { kind: 'ok', solPerToken: 0.0003, source: 'Jupiter' };

/** A token check that read `symbol` as the coin's own ticker. */
function claims(mint: string, symbol: string): TokenSafety {
  return { kind: 'read', mint, verdict: 'ok', blocks: [], warnings: [], facts: null, name: symbol, symbol, metadataSource: 'metaplex' };
}

function readers(o: { tiers?: Read<AmmConfigView[]>; pools?: Read<RangePool[]>; positions?: Read<WalletPositionsRead>; market?: OutsidePrice; freeze?: Read<MintFreeze>; checks?: TokenSafety[] } = {}): RangeReaders {
  const t = tier();
  return {
    programId: PROG,
    feeTiers: vi.fn(async () => o.tiers ?? { kind: 'ok' as const, value: [t] }),
    pairPools: vi.fn(async () => o.pools ?? { kind: 'ok' as const, value: [poolOn(t)] }),
    walletPositions: vi.fn(async () => o.positions ?? { kind: 'ok' as const, value: { positions: [], unread: [] } }),
    outsidePrice: vi.fn(async () => o.market ?? MARKET_AGREES),
    freezeAuthority: vi.fn(async () => o.freeze ?? { kind: 'ok' as const, value: { kind: 'mint' as const, freezeAuthority: null, decimals: 6 } }),
    // A mint with no check given reads as unread: the page then names it by its address alone.
    tokenSafety: vi.fn(async (mints: string[]) => new Map(mints.map((m): [string, TokenSafety] => [m, o.checks?.find((c) => c.mint === m) ?? { kind: 'unread', mint: m, detail: 'not given in this test' }]))),
  };
}

/** The page's address as it stands, for the tests that check what a reload would open; and Back. */
let go: ((delta: number) => void) | null = null;
function Where() {
  const navigate = useNavigate();
  useEffect(() => {
    go = (delta) => { void navigate(delta); };
  });
  return <output data-testid="where" hidden>{useLocation().search}</output>;
}
const where = () => new URLSearchParams(screen.getByTestId('where').textContent ?? '');

function show(r: RangeReaders, api: RangeWriteApi | null = fakeApi(), mode: 'on' | 'withdraw-only' | 'off' = 'on', path = '/range-pools') {
  const load = vi.fn(async () => api!);
  render(
    <MemoryRouter initialEntries={[path]}>
      <RangeInner readers={r} load={load} mode={mode} />
      <Where />
    </MemoryRouter>,
  );
  return load;
}

beforeEach(() => {
  wallet.publicKey = null;
  wallet.signTransaction = undefined;
  sessionStorage.clear();
});

describe('how a range position earns', () => {
  it('How it works says fees wait until you collect them, and how a reward is shared and paid for, with no venue cut', async () => {
    show(readers());
    const card = await screen.findByTestId('range-earns');
    await waitFor(() => expect(card.textContent).toContain('stay with your position until you collect them.'));
    const reward = within(card).getByText(
      'If a pool runs a reward, positions in range share it by their liquidity. Whoever starts a reward pays for all of it up front, and the venue takes no cut of it.',
    );
    expect(reward.closest('details')).not.toBeNull();
  });

  it('says what LPs keep and what the venue keeps, from the pool’s fee tier, and that out of range earns nothing', async () => {
    show(readers());
    const card = await screen.findByTestId('range-earns');
    await waitFor(() => expect(card.textContent).toContain('pays a 1% fee'));
    expect(card.textContent).toContain('Positions in range share 84% of it (0.84% of the swap)');
    expect(card.textContent).toContain('The venue keeps 16% (0.16% of the swap)');
    // The venue's other take, the program's pool-opening fee: in plain sight, not in the fine print.
    const opening = within(card).getByText('Whoever opens a new range pool also pays the venue 0.5 SOL, to the team’s vault.');
    expect(opening.closest('details')).toBeNull();
    // Visible, not folded into the fine print.
    const warning = within(card).getByText(/Out of range, a position earns nothing/);
    expect(warning.closest('details')).toBeNull();
    // Where the venue's cut goes, as the Rates card says it: the agreed split, in the fine print.
    const split = within(card).getByText(/The venue’s cut is split: 10\.4% of each fee \(0\.104% of the swap\) to the team’s vault, .* and 5\.6% of each fee \(0\.056% of the swap\) to the island’s Workshop, the island’s agreed share\./);
    expect(split.closest('details')).not.toBeNull();
    expect(card.textContent).toContain(PLATFORM_TREASURY_VAULT.toBase58());
    expect(card.textContent).toContain(WORKSHOP_WALLET.toBase58());
    expect(within(card).queryByTestId('range-venue-elsewhere')).toBeNull();
  });

  it('a tier that sends part of the venue’s cut to any other wallet is said in bold, in plain sight, naming it', async () => {
    const stranger = key(77);
    const t = tier({ fundOwner: stranger });
    show(readers({ tiers: { kind: 'ok', value: [t] }, pools: { kind: 'ok', value: [poolOn(t)] } }));
    const flag = await screen.findByTestId('range-venue-elsewhere');
    expect(flag.closest('details')).toBeNull();
    expect(flag.querySelector('strong')?.textContent).toMatch(/does not follow the agreed split .* 5\.6% of each fee \(0\.056% of the swap\) to another wallet\./);
    expect(flag.textContent).toContain(stranger.toBase58());
  });

  it('the vault as the tier’s fund owner (the program’s default) loses the island its share: said in bold, in plain sight', async () => {
    const t = tier({ fundOwner: PLATFORM_TREASURY_VAULT });
    show(readers({ tiers: { kind: 'ok', value: [t] }, pools: { kind: 'ok', value: [poolOn(t)] } }));
    const flag = await screen.findByTestId('range-venue-elsewhere');
    expect(flag.closest('details')).toBeNull();
    expect(flag.querySelector('strong')?.textContent).toMatch(/16% of each fee \(0\.16% of the swap\) to the team’s vault, 0% of each fee \(0% of the swap\) to the island’s Workshop\./);
  });

  it('a pool with a dynamic fee: the card says the fee as a range and each share of the swap as a floor, as the position link does', async () => {
    const t = tier();
    const base = poolOn(t);
    const dyn: RangePool = { ...base, pool: { ...base.pool, dynamicFeeInfo: { ...(base.pool.dynamicFeeInfo ?? {}), dynamicFeeControl: 99_999, maxVolatilityAccumulator: 100_000 } as NonNullable<RangePool['pool']['dynamicFeeInfo']> } };
    show(readers({ pools: { kind: 'ok', value: [dyn] } }));
    const card = await screen.findByTestId('range-earns');
    await waitFor(() => expect(card.textContent).toContain('pays a 1% to 4% fee'));
    expect(card.textContent).toContain('share 84% of it (at least 0.84% of the swap)');
    expect(card.textContent).toContain('The venue keeps 16% (at least 0.16% of the swap)');
    expect(within(await screen.findByTestId('range-pools')).getByText(/1% to 4% fee per swap/)).toBeInTheDocument();
  });

  it('a tier with another split is said with that split: nothing is hard-coded', async () => {
    const t = tier({ tradeFeeRate: 2_500, protocolFeeRate: 100_000, fundFeeRate: 20_000 });
    show(readers({ tiers: { kind: 'ok', value: [t] }, pools: { kind: 'ok', value: [poolOn(t)] } }));
    const card = await screen.findByTestId('range-earns');
    await waitFor(() => expect(card.textContent).toContain('pays a 0.25% fee'));
    expect(card.textContent).toContain('share 88% of it (0.22% of the swap)');
    expect(card.textContent).toContain('The venue keeps 12% (0.03% of the swap)');
  });
});

describe('picking a pool', () => {
  it('fee tiers that did not read are said as unread, never as no pools', async () => {
    show(readers({ tiers: { kind: 'unread', detail: 'down' } }));
    const card = await screen.findByTestId('range-pools');
    await waitFor(() => expect(card.textContent).toContain('could not be read just now. This does not mean there are none.'));
    expect(card.textContent).not.toContain('No range pool');
  });

  it('a pair with no pool on any tier says so', async () => {
    show(readers({ pools: { kind: 'ok', value: [] } }));
    const card = await screen.findByTestId('range-pools');
    await waitFor(() => expect(card.textContent).toContain('No range pool for BAYLA with SOL yet.'));
    expect(screen.queryByTestId('range-open')).toBeNull();
    // With no pool to read a tier from, how a position earns is said without numbers.
    expect(screen.getByTestId('range-earns')).toHaveTextContent('Each swap through your range pays the pool’s fee. Positions in range share most of it');
  });

  it('shows the pool’s fee and price now', async () => {
    show(readers());
    const card = await screen.findByTestId('range-pools');
    await waitFor(() => expect(card.textContent).toContain('1% fee per swap'));
    expect(card.textContent).toContain('Pool price now 0.0003 SOL per BAYLA');
  });
});

describe('opening a new pool', () => {
  const noPool = { pools: { kind: 'ok' as const, value: [] } };
  const pickAndType = async (card: HTMLElement, amount = '2.5') => {
    fireEvent.click(await within(card).findByRole('button', { name: 'Wide' }));
    fireEvent.change(within(card).getByLabelText(/How much BAYLA to put in/), { target: { value: amount } });
  };

  it('a fee tier and no pool: says what opening costs and how a position earns, in plain sight, each coin by ticker and whole address', async () => {
    show(readers(noPool));
    const card = await screen.findByTestId('range-create');
    // The empty notice above points down to it.
    expect(screen.getByTestId('range-pools').textContent).toContain('No range pool for BAYLA with SOL yet. Open it below.');
    expect(card.textContent).toContain(`BAYLA · ${BAYLA_MINT}`);
    expect(card.textContent).toContain(`SOL · ${WSOL_MINT}`);
    const cost = within(card).getByText(/Opening this pool costs 0\.5 SOL, paid to the team’s vault/);
    expect(cost.textContent).toContain(`(${PLATFORM_TREASURY_VAULT.toBase58()}). It is not refunded.`);
    expect(cost.textContent).toContain('deposits for the pool’s own accounts and its first price bands, which never come back');
    expect(cost.closest('details')).toBeNull();
    const earns = within(card).getByTestId('range-create-earns');
    expect(earns.textContent).toBe(
      'Positions in range share 84% of each 1% swap fee (0.84% of the swap), split by how much liquidity each has at the current price. The venue keeps 16% (0.16% of the swap).',
    );
    expect(earns.closest('details')).toBeNull();
    expect(card.textContent).toMatch(/10\.4% of each fee \(0\.104% of the swap\) to the team’s vault, .* and 5\.6% of each fee \(0\.056% of the swap\) to the island’s Workshop/);
    // The opening price starts at the market's.
    await waitFor(() => expect((within(card).getByLabelText(/Opening price \(SOL per BAYLA\)/) as HTMLInputElement).value).toBe('0.0003'));
    expect(within(card).getByRole('button', { name: 'Use the market price (Jupiter): 0.0003 SOL per BAYLA' })).toBeInTheDocument();
  });

  it('draws the first range against the opening price and the market’s', async () => {
    show(readers(noPool));
    const card = await screen.findByTestId('range-create');
    await waitFor(() => expect((within(card).getByLabelText(/Opening price/) as HTMLInputElement).value).toBe('0.0003'));
    const strip = await within(card).findByTestId('range-strip');
    expect(within(strip).getByRole('img').getAttribute('aria-label')).toBe('The opening price, 0.0003 SOL per BAYLA. The market price is 0.0003 SOL per BAYLA.');
    expect(strip.textContent).toContain('opening price');
    await pickAndType(card);
    expect(strip.getAttribute('data-where')).toBe('inside');
    expect(within(strip).getByTestId('range-strip-band')).toBeInTheDocument();
  });

  it('Review builds the pool and its first position at the opening price, the typed amount exactly', async () => {
    wallet.publicKey = ME;
    wallet.signTransaction = vi.fn();
    const api = fakeApi();
    const r = readers(noPool);
    show(r, api);
    const card = await screen.findByTestId('range-create');
    await waitFor(() => expect((within(card).getByLabelText(/Opening price/) as HTMLInputElement).value).toBe('0.0003'));
    await pickAndType(card);
    expect(within(card).getByTestId('range-create-plan').textContent).toMatch(/You put in2\.5 BAYLA and .* SOL, exactly/);
    const review = await within(card).findByRole('button', { name: 'Review: open the pool and your position' });
    await waitFor(() => expect((review as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(review);
    await waitFor(() => expect(api.prepareRangeCreate).toHaveBeenCalledTimes(1));
    const [, gotCfg, gotProgram, gotReads, args] = vi.mocked(api.prepareRangeCreate).mock.calls[0]!;
    expect(gotCfg).toBe(cfg);
    expect(gotProgram.equals(PROG)).toBe(true);
    expect(gotReads).toBe(r);
    expect(args.owner.equals(ME)).toBe(true);
    expect([args.tokenMint.toBase58(), args.coinMint.toBase58()]).toEqual([BAYLA_MINT, WSOL_MINT]);
    expect(args.startPrice).toEqual({ num: 3n, den: 10_000n });
    expect([args.side, args.amount]).toEqual(['token', 2_500_000n]);
    expect(args.txVersion).toBe('legacy');
    expect(args.tickLower).toBeLessThan(TICK);
    expect(args.tickUpper).toBeGreaterThan(TICK);
    expect(api.prepareRangeOpen).not.toHaveBeenCalled();
    await within(card).findByText(/The fake builder built nothing/);
  });

  it('a wallet that signs version 1 (Phantom) gets its pool opening built as version 1', async () => {
    wallet.publicKey = ME;
    wallet.signTransaction = vi.fn();
    v1.on = true;
    try {
      const api = fakeApi();
      show(readers(noPool), api);
      const card = await screen.findByTestId('range-create');
      await waitFor(() => expect((within(card).getByLabelText(/Opening price/) as HTMLInputElement).value).toBe('0.0003'));
      await pickAndType(card);
      const review = await within(card).findByRole('button', { name: 'Review: open the pool and your position' });
      await waitFor(() => expect((review as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(review);
      await waitFor(() => expect(api.prepareRangeCreate).toHaveBeenCalledTimes(1));
      expect(vi.mocked(api.prepareRangeCreate).mock.calls[0]![4].txVersion).toBe(1);
    } finally {
      v1.on = false;
    }
  });

  it('an opening price more than 3% off the market keeps Review off, and says why', async () => {
    wallet.publicKey = ME;
    wallet.signTransaction = vi.fn();
    show(readers(noPool));
    const card = await screen.findByTestId('range-create');
    const price = await within(card).findByLabelText(/Opening price/);
    fireEvent.change(price, { target: { value: '0.00033' } });
    await pickAndType(card);
    expect(card.textContent).toContain('Your opening price is 10% above the market price. The first trader could buy from your deposit at it, so Review stays off.');
    expect((within(card).getByRole('button', { name: 'Review: open the pool and your position' }) as HTMLButtonElement).disabled).toBe(true);
    // Back to the market's price: Review comes back on.
    fireEvent.click(within(card).getByRole('button', { name: /Use the market price/ }));
    await waitFor(() => expect((within(card).getByRole('button', { name: 'Review: open the pool and your position' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it('a token with no market price gets no pool here; a market price that did not read is said as unread', async () => {
    show(readers({ ...noPool, market: { kind: 'no-route', detail: 'no route' } }));
    const card = await screen.findByTestId('range-create');
    await within(card).findByText('This token has no market price, so a pool for it would be its launch. The venue does not open launches this way.');
    expect(within(card).queryByLabelText(/Opening price/)).toBeNull();
    expect(within(card).queryByRole('button', { name: /Review/ })).toBeNull();
    cleanup();
    show(readers({ ...noPool, market: { kind: 'unread', detail: 'timed out' } }));
    const again = await screen.findByTestId('range-create');
    await within(again).findByText(/The market price could not be read just now \(timed out\)\. This does not mean there is none\./);
    expect(within(again).getByRole('button', { name: 'Read again' })).toBeInTheDocument();
    expect(within(again).queryByLabelText(/Opening price/)).toBeNull();
  });

  it('no card while a pool exists for the pair, while no tier exists, or for a tier at any index but 0', async () => {
    show(readers());
    await screen.findByTestId('range-open');
    expect(screen.queryByTestId('range-create')).toBeNull();
    cleanup();
    show(readers({ ...noPool, tiers: { kind: 'ok', value: [] } }));
    await waitFor(() => expect(screen.getByTestId('range-pools').textContent).toContain('no fee tiers'));
    expect(screen.queryByTestId('range-create')).toBeNull();
    cleanup();
    show(readers({ ...noPool, tiers: { kind: 'ok', value: [{ ...tier(), index: 1 }] } }));
    await waitFor(() => expect(screen.getByTestId('range-pools').textContent).toContain('No range pool for BAYLA with SOL yet.'));
    expect(screen.queryByTestId('range-create')).toBeNull();
    expect(screen.getByTestId('range-pools').textContent).not.toContain('Open it below');
  });
});

describe('naming the token (owner, 2026-10-22: every coin shows its ticker; a copy reads "fake SOY")', () => {
  const COPY = key(70).toBase58();
  const CRYING = key(71).toBase58();

  /** A pool of `tokenMint` with SOL, in the program's own mint order. */
  function poolFor(tokenMint: string, config: AmmConfigView): RangePool {
    const { token0, token1 } = sortMints(new PublicKey(tokenMint), new PublicKey(WSOL_MINT));
    const tokenIs0 = token0.toBase58() === tokenMint;
    const data = encodePool({
      ammConfig: CONFIG, mint0: token0, mint1: token1, vault0: key(5), vault1: key(6), observation: key(7),
      decimals0: tokenIs0 ? 6 : 9, decimals1: tokenIs0 ? 9 : 6, tickSpacing: 120, liquidity: 10n ** 12n, sqrtPriceX64: SQRT, tickCurrent: TICK,
    });
    return { pool: decodePoolState(POOL.toBase58(), data)!, config };
  }

  it('the card that opens a copy’s pool names it "fake SOY", with its whole address, in its rows and its range', async () => {
    show(readers({ pools: { kind: 'ok', value: [] }, checks: [claims(COPY, 'SOY')] }), fakeApi(), 'on', `/range-pools?mint=${COPY}`);
    const card = await screen.findByTestId('range-create');
    await waitFor(() => expect(card.textContent).toContain(`fake SOY · ${COPY}`));
    await waitFor(() => expect(within(card).getByLabelText(/Opening price \(SOL per fake SOY\)/)).toBeInTheDocument());
    // The range presets and the amount say it too.
    fireEvent.click(await within(card).findByRole('button', { name: 'fake SOY only, above the opening price' }));
    expect(within(card).getByLabelText(/How much fake SOY to put in/)).toBeInTheDocument();
    expect(card.textContent).not.toContain('Unknown token');
  });

  it('a copy of SOY’s ticker, picked by link, reads "fake SOY" everywhere, with its whole address', async () => {
    show(readers({ pools: { kind: 'ok', value: [] }, checks: [claims(COPY, 'SOY')] }), fakeApi(), 'on', `/range-pools?mint=${COPY}`);
    const card = await screen.findByTestId('range-pools');
    await waitFor(() => expect(card.textContent).toContain('No range pool for fake SOY with SOL yet.'));
    expect(within(card).getByText('fake SOY')).toBeInTheDocument();
    expect(within(card).getByText(COPY)).toBeInTheDocument();
  });

  it('any other coin shows the ticker it gives itself, with its whole address', async () => {
    show(readers({ pools: { kind: 'ok', value: [] }, checks: [claims(CRYING, 'CRYING')] }), fakeApi(), 'on', `/range-pools?mint=${CRYING}`);
    const card = await screen.findByTestId('range-pools');
    await waitFor(() => expect(card.textContent).toContain('No range pool for CRYING with SOL yet.'));
    expect(within(card).getByText(CRYING)).toBeInTheDocument();
  });

  it('a ticker that did not read is never guessed: the coin is its whole address', async () => {
    show(readers({ pools: { kind: 'ok', value: [] } }), fakeApi(), 'on', `/range-pools?mint=${COPY}`);
    const card = await screen.findByTestId('range-pools');
    await waitFor(() => expect(card.textContent).toContain('No range pool for this token with SOL yet.'));
    expect(within(card).getAllByText(COPY)).toHaveLength(1);
    expect(card.textContent).not.toContain('Token address');
  });

  it('our own coin keeps the site’s name, whatever its check says, and needs no address row', async () => {
    show(readers({ pools: { kind: 'ok', value: [] }, checks: [claims(BAYLA_MINT, 'NOT BAYLA')] }));
    const card = await screen.findByTestId('range-pools');
    await waitFor(() => expect(card.textContent).toContain('No range pool for BAYLA with SOL yet.'));
    expect(card.textContent).not.toContain('Token address');
  });

  it('a position in a copy’s pool says "fake SOY" in its pool, holdings and fees, with the whole address', async () => {
    wallet.publicKey = ME;
    wallet.signTransaction = vi.fn();
    const rp = poolFor(COPY, tier());
    const position = positionOf({ n: 1, lower: TICK - 1200 - (TICK % 120), upper: TICK + 1200 - (TICK % 120), status: 'in-range', fees: { fee0: 5_000_000n, fee1: 7_000_000n } }, rp);
    show(readers({ positions: { kind: 'ok', value: { positions: [position], unread: [] } }, checks: [claims(COPY, 'SOY')] }));
    const row = await screen.findByTestId('range-position');
    await waitFor(() => expect(row.textContent).toContain('fake SOY with SOL, 1% fee per swap'));
    expect(row.textContent).toMatch(/Holds now.* fake SOY and .* SOL/);
    expect(within(row).getByText(COPY)).toBeInTheDocument();
  });
});

describe('picking a range', () => {
  it('draws the range: this pool’s price and the market’s on one axis, the picked range as a band that says whether the price is in it', async () => {
    show(readers({ market: { kind: 'ok', solPerToken: 0.0004, source: 'Jupiter' } }));
    const open = await screen.findByTestId('range-open');
    const strip = await within(open).findByTestId('range-strip');
    await waitFor(() => expect(within(strip).getByRole('img').getAttribute('aria-label')).toBe('This pool’s price, 0.0003 SOL per BAYLA. The market price is 0.0004 SOL per BAYLA.'));
    expect(strip.getAttribute('data-where')).toBe('none');
    expect(strip.textContent).toContain('pick a range to see it here');
    expect(within(strip).queryByTestId('range-strip-band')).toBeNull();
    fireEvent.click(within(open).getByRole('button', { name: 'Wide' }));
    expect(strip.getAttribute('data-where')).toBe('inside');
    expect(within(strip).getByTestId('range-strip-band')).toBeInTheDocument();
    expect(strip.textContent).toContain('in range: earning from the first swap');
    expect(within(strip).getByRole('img').getAttribute('aria-label')).toMatch(/^This pool’s price, 0\.0003 SOL per BAYLA, is inside your range, .* SOL per BAYLA to .* SOL per BAYLA\./);
    fireEvent.click(within(open).getByRole('button', { name: 'BAYLA only, above this pool’s price' }));
    expect(strip.getAttribute('data-where')).toBe('below');
    expect(strip.textContent).toContain('out of range now: earns once the price reaches it');
  });

  it('BAYLA only, above this pool’s price: holds BAYLA only, takes no SOL, and says it earns nothing until the price rises', async () => {
    show(readers());
    const open = await screen.findByTestId('range-open');
    fireEvent.click(within(open).getByRole('button', { name: 'BAYLA only, above this pool’s price' }));
    expect(open.textContent).toContain('This range is above this pool’s price, so it holds BAYLA only.');
    fireEvent.change(within(open).getByLabelText(/How much BAYLA to put in/), { target: { value: '1000' } });
    const plan = await within(open).findByTestId('range-plan');
    expect(plan.textContent).toMatch(/You put in about\s*990\.\d+ BAYLA and 0 SOL/);
  });

  it('the card’s “You put in about” is the review’s: planned from the amount less the tolerance, as the builder plans it', async () => {
    show(readers());
    const open = await screen.findByTestId('range-open');
    fireEvent.click(within(open).getByRole('button', { name: 'Wide' }));
    fireEvent.change(within(open).getByLabelText(/How much BAYLA to put in/), { target: { value: '2.5' } });
    const plan = await within(open).findByTestId('range-plan');
    const view = poolOn(tier()).pool;
    const pair = pairOf(view)!;
    const range = presetRange(pair, view, 'wide');
    if (typeof range !== 'object') throw new Error('range');
    const want = depositFrom(pair, view, range, 'token', planFromCeiling(2_500_000n, 100))!;
    expect(plan.textContent).toContain(bothAmounts(pair, want.amount0, want.amount1));
  });

  it('shows this pool’s price beside the market’s (Jupiter), and warns before Review when they differ', async () => {
    show(readers({ market: { kind: 'ok', solPerToken: 0.0004, source: 'Jupiter' } }));
    const open = await screen.findByTestId('range-open');
    await waitFor(() => expect(open.textContent).toContain('Market price (Jupiter)0.0004 SOL per BAYLA'));
    expect(open.textContent).toContain('This pool’s price now0.0003 SOL per BAYLA');
    const warning = within(open).getByText(/^This pool’s price is 25% below the market price\. Anyone can open a range pool at any price/);
    // Before the presets and before Review.
    const presets = within(open).getByRole('group', { name: 'Range presets' });
    expect(warning.compareDocumentPosition(presets) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a market price that agrees is shown, with no warning', async () => {
    show(readers());
    const open = await screen.findByTestId('range-open');
    await waitFor(() => expect(open.textContent).toContain('Market price (Jupiter)0.0003 SOL per BAYLA'));
    expect(open.textContent).not.toMatch(/the market price\. Anyone can open/);
  });

  it('no route on Jupiter is said beside this pool’s price, never read as agreeing', async () => {
    show(readers({ market: { kind: 'no-route', detail: 'Jupiter has no route for this token' } }));
    const open = await screen.findByTestId('range-open');
    await waitFor(() => expect(open.textContent).toContain('Market price (Jupiter)none: Jupiter has no route for this pair'));
    expect(open.textContent).toContain('so there is no market price to check this pool’s price against');
  });

  it('the TOKEN can be the freezable one: USDC as the token says Circle can freeze it, where it is picked', async () => {
    show(readers(), fakeApi(), 'on', `/range-pools?mint=${USDC_QUOTE.mint}`);
    const card = await screen.findByTestId('range-pools');
    await waitFor(() => expect(within(card).getByTestId('lp-coin-risk')).toHaveTextContent(/Circle/));
    expect(within(card).getAllByTestId('lp-coin-risk')).toHaveLength(1);
  });

  it('a token with a live freeze authority is said where it is picked, in the LP deposit’s words; none says nothing, an unread check says so', async () => {
    const freezable = key(91).toBase58();
    const auth = key(92).toBase58();
    show(readers({ freeze: { kind: 'ok', value: { kind: 'mint', freezeAuthority: auth, decimals: 6 } } }), fakeApi(), 'on', `/range-pools?mint=${freezable}`);
    const card = await screen.findByTestId('range-pools');
    await waitFor(() => expect(within(card).getByTestId('range-token-freeze')).toHaveTextContent(`Its creator can freeze any account that holds it (freeze authority ${auth}), a pool’s own and yours included.`));
  });

  it('an address that is not a token mint is said as that, apart from a check that failed', async () => {
    const notMint = key(93).toBase58();
    show(readers({ freeze: { kind: 'ok', value: { kind: 'not-a-mint', detail: 'the account is not owned by a token program' } } }), fakeApi(), 'on', `/range-pools?mint=${notMint}`);
    const card = await screen.findByTestId('range-pools');
    await waitFor(() => expect(within(card).getByTestId('range-token-freeze')).toHaveTextContent('This address is not a token mint (the account is not owned by a token program)'));
    expect(within(card).getByTestId('range-token-freeze')).not.toHaveTextContent('could not be read');
  });

  it('no freeze authority: nothing is said; a freeze check that did not read: said as unread, never as safe', async () => {
    show(readers());
    const card = await screen.findByTestId('range-pools');
    await waitFor(() => expect(card.textContent).toContain('1% fee per swap'));
    expect(within(card).queryByTestId('range-token-freeze')).toBeNull();
    cleanup();
    show(readers({ freeze: { kind: 'unread', detail: 'down' } }));
    const again = await screen.findByTestId('range-pools');
    await waitFor(() => expect(within(again).getByTestId('range-token-freeze')).toHaveTextContent('could not be read just now (down)'));
  });

  it('paired with USDC, the picker says Circle can freeze the pool’s USDC, where the coin is chosen', async () => {
    show(readers());
    const card = await screen.findByTestId('range-pools');
    expect(within(card).queryByTestId('lp-coin-risk')).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: 'With USDC' }));
    await waitFor(() => expect(within(card).getByTestId('lp-coin-risk')).toHaveTextContent(/Circle/));
  });

  it('a market price is never taken through our own pools: our range, constant-product and launch programs, and the one the page reads', () => {
    expect(new Set(ownPoolPrograms([PROG.toBase58()]))).toEqual(new Set([LIVE_PROGRAM_ID!.toBase58(), RANGE_PROGRAM_ADDRESS, LAUNCH_PROGRAM_ID.toBase58(), PROG.toBase58()]));
  });

  it('a market price that could not be read is said as unread: never as agreeing, never as 0%', async () => {
    show(readers({ market: { kind: 'unread', detail: 'Jupiter’s price came through our own pools, so it is not an outside price' } }));
    const open = await screen.findByTestId('range-open');
    await waitFor(() => expect(open.textContent).toContain('Market price (Jupiter)could not be read just now (Jupiter’s price came through our own pools, so it is not an outside price)'));
    expect(open.textContent).not.toMatch(/0% (above|below)|the market price\. Anyone can open/);
  });

  it('SOL only, below: holds SOL only and the amount is of SOL', async () => {
    show(readers());
    const open = await screen.findByTestId('range-open');
    fireEvent.click(within(open).getByRole('button', { name: 'SOL only, below' }));
    expect(open.textContent).toContain('This range is below this pool’s price, so it holds SOL only.');
    expect(within(open).getByLabelText(/How much SOL to put in/)).toBeTruthy();
  });

  it('typed prices the wrong way round are refused in words', async () => {
    show(readers());
    const open = await screen.findByTestId('range-open');
    fireEvent.change(within(open).getByLabelText(/Lowest price/), { target: { value: '0.0005' } });
    fireEvent.change(within(open).getByLabelText(/Highest price/), { target: { value: '0.0002' } });
    expect(within(open).getByRole('alert').textContent).toBe('The lowest price must be below the highest.');
  });

  it('Review asks the builder for exactly the range, side, amount and tolerance on screen', async () => {
    wallet.publicKey = ME;
    wallet.signTransaction = vi.fn();
    const api = fakeApi();
    const r = readers();
    show(r, api);
    const open = await screen.findByTestId('range-open');
    fireEvent.click(within(open).getByRole('button', { name: 'Wide' }));
    fireEvent.change(within(open).getByLabelText(/How much BAYLA to put in/), { target: { value: '2.5' } });
    const review = await within(open).findByRole('button', { name: 'Review: open this position' });
    await waitFor(() => expect((review as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(review);
    await waitFor(() => expect(api.prepareRangeOpen).toHaveBeenCalledTimes(1));
    const [, gotCfg, gotProgram, gotReads, args] = vi.mocked(api.prepareRangeOpen).mock.calls[0]!;
    expect(gotCfg).toBe(cfg);
    expect(gotProgram.equals(PROG)).toBe(true);
    // The opening's market check asks the section's own reader, which refuses a range pool's price.
    expect(gotReads).toBe(r);
    expect(args.owner.equals(ME)).toBe(true);
    expect(args.pool.equals(POOL)).toBe(true);
    expect([args.side, args.amount, args.toleranceBps]).toEqual(['token', 2_500_000n, 100]);
    expect(args.tickLower).toBeLessThan(TICK);
    expect(args.tickUpper).toBeGreaterThan(TICK);
    await within(open).findByText(/The fake builder built nothing/);
  });

  it('with LP’s switch on withdraw-only, amounts are worked out but nothing can be opened', async () => {
    wallet.publicKey = ME;
    wallet.signTransaction = vi.fn();
    show(readers(), fakeApi(), 'withdraw-only');
    const open = await screen.findByTestId('range-open');
    fireEvent.click(within(open).getByRole('button', { name: 'Wide' }));
    fireEvent.change(within(open).getByLabelText(/How much BAYLA to put in/), { target: { value: '2.5' } });
    const review = await within(open).findByRole('button', { name: 'Review: open this position' });
    expect((review as HTMLButtonElement).disabled).toBe(true);
    expect(open.textContent).toContain('opening a position is not switched on here');
  });
});

// What you put in is rounded up at the sixth decimal shown. BAYLA has six decimals and SOL is said
// to the lamport, so only a token kept to more decimals shows it: one with nine, at 0.0003 SOL.
describe('what you put in rounds up, for a token kept to nine decimals', () => {
  const NINE = key(73).toBase58();
  const nineReads = (pools: RangePool[]) =>
    readers({ pools: { kind: 'ok', value: pools }, checks: [claims(NINE, 'NINE')], freeze: { kind: 'ok', value: { kind: 'mint', freezeAuthority: null, decimals: 9 } } });

  /** NINE's pool with SOL, both at nine decimals, priced at 0.0003 SOL per NINE. */
  function ninePool(): RangePool {
    const { token0, token1 } = sortMints(new PublicKey(NINE), new PublicKey(WSOL_MINT));
    const [num, den] = token0.toBase58() === NINE ? [3n, 10_000n] : [10_000n, 3n];
    let x = 1n << 100n;
    const n = (num << 128n) / den;
    for (let i = 0; i < 200; i++) x = (x + n / x) >> 1n;
    while (x * x > n) x -= 1n;
    const data = encodePool({
      ammConfig: CONFIG, mint0: token0, mint1: token1, vault0: key(5), vault1: key(6), observation: key(7),
      decimals0: 9, decimals1: 9, tickSpacing: 120, liquidity: 10n ** 12n, sqrtPriceX64: x, tickCurrent: getTickAtSqrtPrice(x),
    });
    return { pool: decodePoolState(POOL.toBase58(), data)!, config: tier() };
  }

  it('the pick card’s “You put in about” is the review’s plan, the token rounded up', async () => {
    const rp = ninePool();
    show(nineReads([rp]), fakeApi(), 'on', `/range-pools?mint=${NINE}`);
    const open = await screen.findByTestId('range-open');
    fireEvent.click(await within(open).findByRole('button', { name: 'Wide' }));
    fireEvent.change(within(open).getByLabelText(/How much NINE to put in/), { target: { value: '2.5' } });
    const plan = await within(open).findByTestId('range-plan');
    const pair = withTokenLabel(pairOf(rp.pool)!, 'NINE');
    const range = presetRange(pair, rp.pool, 'wide');
    if (typeof range !== 'object') throw new Error('range');
    const want = depositFrom(pair, rp.pool, range, 'token', planFromCeiling(2_500_000_000n, 100))!;
    expect(bothAmounts(pair, want.amount0, want.amount1, true)).not.toBe(bothAmounts(pair, want.amount0, want.amount1));
    expect(within(plan).getByText('You put in about').nextElementSibling?.textContent).toBe(bothAmounts(pair, want.amount0, want.amount1, true));
  });

  it('the opening card’s “You put in” rounds the typed token amount up at the sixth decimal', async () => {
    show(nineReads([]), fakeApi(), 'on', `/range-pools?mint=${NINE}`);
    const card = await screen.findByTestId('range-create');
    await waitFor(() => expect((within(card).getByLabelText(/Opening price/) as HTMLInputElement).value).toBe('0.0003'));
    fireEvent.click(await within(card).findByRole('button', { name: 'Wide' }));
    // 2.5000001 NINE: 2.500001 rounded up at the sixth decimal, where a cut says 2.5.
    fireEvent.change(within(card).getByLabelText(/How much NINE to put in/), { target: { value: '2.5000001' } });
    const plan = await within(card).findByTestId('range-create-plan');
    expect(within(plan).getByText('You put in').nextElementSibling?.textContent).toMatch(/^2\.500001 NINE and \d+\.\d+ SOL, exactly$/);
  });
});

describe('your positions', () => {
  // The dashboard links a position whose pair this page cannot pick here (readSolanaRangePositions).
  it('the card is where a link to your range positions lands (#your-range-positions)', async () => {
    show(readers());
    expect(await screen.findByTestId('range-positions')).toHaveAttribute('id', 'your-range-positions');
  });

  it('asks for a wallet first', async () => {
    show(readers());
    const card = await screen.findByTestId('range-positions');
    expect(card.textContent).toContain('Connect a wallet to see the range positions it holds.');
  });

  it('says in range or not, the fees, and offers Collect, Remove and Close; a fee it could not work out is said, never zero', async () => {
    wallet.publicKey = ME;
    wallet.signTransaction = vi.fn();
    const rp = poolOn(tier());
    const api = fakeApi();
    show(
      readers({
        positions: {
          kind: 'ok',
          value: {
            positions: [
              positionOf({ n: 1, lower: TICK - 1200 - (TICK % 120), upper: TICK + 1200 - (TICK % 120), status: 'in-range', fees: { fee0: 5_000_000n, fee1: 7_000_000n } }, rp),
              positionOf({ n: 2, lower: TICK + 2400 - (TICK % 120), upper: TICK + 3600 - (TICK % 120), status: 'below', fees: null }, rp),
            ],
            unread: [{ position: key(99).toBase58(), detail: 'its pool or the pool’s fee tier did not read' }],
          },
        },
      }),
      api,
    );
    const card = await screen.findByTestId('range-positions');
    const rows = await within(card).findAllByTestId('range-position');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('In range: earning fees now.');
    expect(rows[1]!.textContent).toContain('Out of range (the price is below it): earning nothing until the price comes back into it.');
    expect(rows[1]!.textContent).toContain('could not be worked out just now; Collect pays them in full all the same');
    expect(card.textContent).toContain(`A position (${key(99).toBase58()}) could not be read just now`);
    // Collect asks for a take-out of nothing, with no Review press (one press); Close for the closing.
    const claim = within(rows[0]!).getByRole('button', { name: 'Collect' });
    await waitFor(() => expect((claim as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(claim);
    await waitFor(() => expect(api.prepareRangeRemove).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.prepareRangeRemove).mock.calls[0]![3]).toMatchObject({ percent: 0 });
  });

  it('Close asks for the closing of that position', async () => {
    wallet.publicKey = ME;
    wallet.signTransaction = vi.fn();
    const rp = poolOn(tier());
    const api = fakeApi();
    const w = positionOf({ n: 3, lower: -1200, upper: 1200, status: 'in-range', fees: { fee0: 0n, fee1: 0n } }, rp);
    show(readers({ positions: { kind: 'ok', value: { positions: [w], unread: [] } } }), api);
    const row = await screen.findByTestId('range-position');
    // No fees earned and no reward on the pool: nothing to collect.
    await waitFor(() => expect((within(row).getByRole('button', { name: 'Close' }) as HTMLButtonElement).disabled).toBe(false));
    expect((within(row).getByRole('button', { name: 'Collect' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(row).getByRole('button', { name: 'Close' }));
    expect(row.textContent).toContain('Takes everything out, fees and rewards included, then burns');
    fireEvent.click(within(row).getByRole('button', { name: 'Review: close the position' }));
    await waitFor(() => expect(api.prepareRangeClose).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.prepareRangeClose).mock.calls[0]![3].position.toBase58()).toBe(w.position.address);
  });

  it('a position held as a classic SPL-Token NFT is listed, says this site cannot take it out yet, and offers no button that would fail', async () => {
    wallet.publicKey = ME;
    wallet.signTransaction = vi.fn();
    const rp = poolOn(tier());
    const w = positionOf({ n: 5, lower: -1200, upper: 1200, status: 'in-range', fees: { fee0: 3n, fee1: 4n }, nftProgram: 'token' }, rp);
    show(readers({ positions: { kind: 'ok', value: { positions: [w], unread: [] } } }));
    const row = await screen.findByTestId('range-position');
    expect(row).toHaveTextContent(w.position.address);
    expect(row).toHaveTextContent('This position’s NFT is a classic SPL token, and this site takes out only positions whose NFT is a Token-2022 one');
    expect(row).toHaveTextContent('It is still yours');
    for (const name of ['Collect', 'Remove', 'Close']) expect(within(row).queryByRole('button', { name })).toBeNull();
  });

  const REWARD = [{ mint: new PublicKey(BAYLA_MINT), vault: key(30) }];

  it('Collect is enabled with fees 0 and a reward owed: the row says each figure, as of the chain’s clock, and Review asks for a collect', async () => {
    wallet.publicKey = ME;
    wallet.signTransaction = vi.fn();
    const rp = poolOn(tier(), { rewards: REWARD });
    const api = fakeApi();
    // 48.2 BAYLA owed at the chain's time 14:02:11 UTC on 24 Oct 2026; no fees at all.
    const w = positionOf({ n: 6, lower: -1200, upper: 1200, status: 'in-range', fees: { fee0: 0n, fee1: 0n }, rewards: [{ index: 0, mint: BAYLA_MINT, owed: 48_200_000n, decimals: 6, feeOnTransfer: false }], chainTime: 1_792_850_531n }, rp);
    show(readers({ positions: { kind: 'ok', value: { positions: [w], unread: [] } } }), api);
    const row = await screen.findByTestId('range-position');
    expect(within(row).getByText('Fees earned').parentElement).toHaveTextContent('0 BAYLA and 0 SOL');
    expect(within(row).getByText('Rewards earned').parentElement).toHaveTextContent('48.2 BAYLA');
    expect(within(row).getByTestId('range-position-read-at').textContent).toBe('As of 14:02:11 UTC, the chain’s clock. Review reads them again.');
    const collect = within(row).getByRole('button', { name: 'Collect' });
    await waitFor(() => expect((collect as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(collect);
    await waitFor(() => expect(api.prepareRangeRemove).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.prepareRangeRemove).mock.calls[0]![3]).toMatchObject({ percent: 0, position: new PublicKey(w.position.address) });
    // Refused before the wallet: Start over closes the panel (the positions are read again), and
    // the row's Collect is the one press again.
    expect(await within(row).findByTestId('tx-outcome')).toHaveAttribute('data-status', 'not-sent');
    fireEvent.click(within(row).getByRole('button', { name: 'Start over' }));
    const again = await within(await screen.findByTestId('range-position')).findByRole('button', { name: 'Collect' });
    await waitFor(() => expect((again as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(again);
    await waitFor(() => expect(api.prepareRangeRemove).toHaveBeenCalledTimes(2));
  });

  it('Collect with no wallet that can sign yet opens its panel and waits: its one button says it opens the wallet', async () => {
    // A wallet that is connected but cannot sign.
    wallet.publicKey = ME;
    wallet.signTransaction = undefined;
    const rp = poolOn(tier(), { rewards: REWARD });
    const api = fakeApi();
    const w = positionOf({ n: 7, lower: -1200, upper: 1200, status: 'in-range', fees: { fee0: 5n, fee1: 0n } }, rp);
    show(readers({ positions: { kind: 'ok', value: { positions: [w], unread: [] } } }), api);
    const row = await screen.findByTestId('range-position');
    const collect = within(row).getByRole('button', { name: 'Collect' });
    await waitFor(() => expect((collect as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(collect);
    expect(within(row).getByText('Pays out what it has earned. The liquidity stays in.')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Open my wallet to collect' })).toBeDisabled();
    expect(api.prepareRangeRemove).not.toHaveBeenCalled();
  });

  it('a pool that runs no reward says so, never a bare 0', async () => {
    wallet.publicKey = ME;
    wallet.signTransaction = vi.fn();
    const rp = poolOn(tier());
    show(readers({ positions: { kind: 'ok', value: { positions: [positionOf({ n: 6, lower: -1200, upper: 1200, status: 'in-range', fees: { fee0: 1n, fee1: 0n } }, rp)], unread: [] } } }));
    const row = await screen.findByTestId('range-position');
    expect(within(row).getByText('Rewards earned').parentElement).toHaveTextContent('none: this pool runs no reward');
  });

  it('rewards that could not be worked out are said, never 0, and Collect stays offered; a coin off the site’s list is named by its whole address', async () => {
    wallet.publicKey = ME;
    wallet.signTransaction = vi.fn();
    const unknown = key(77).toBase58();
    const rp = poolOn(tier(), { rewards: [...REWARD, { mint: new PublicKey(unknown), vault: key(31) }] });
    show(
      readers({
        positions: {
          kind: 'ok',
          value: {
            positions: [
              positionOf({ n: 7, lower: -1200, upper: 1200, status: 'in-range', fees: { fee0: 0n, fee1: 0n }, rewards: null }, rp),
              positionOf({ n: 8, lower: -1200, upper: 1200, status: 'in-range', fees: { fee0: 0n, fee1: 0n }, rewards: [{ index: 1, mint: unknown, owed: 1_500n, decimals: null, feeOnTransfer: null }] }, rp),
            ],
            unread: [],
          },
        },
      }),
    );
    const rows = await screen.findAllByTestId('range-position');
    expect(within(rows[0]!).getByText('Rewards earned').parentElement).toHaveTextContent('could not be worked out just now; Collect pays them in full all the same');
    await waitFor(() => expect((within(rows[0]!).getByRole('button', { name: 'Collect' }) as HTMLButtonElement).disabled).toBe(false));
    expect(within(rows[1]!).getByText('Rewards earned').parentElement).toHaveTextContent(`1500 smallest units of Unknown token · ${unknown}`);
  });

  it('a reward coin off the site’s list is named by the ticker its own check read, with its whole address', async () => {
    wallet.publicKey = ME;
    wallet.signTransaction = vi.fn();
    const koko = key(78).toBase58();
    const rp = poolOn(tier(), { rewards: [{ mint: new PublicKey(koko), vault: key(32) }] });
    const w = positionOf({ n: 9, lower: -1200, upper: 1200, status: 'in-range', fees: { fee0: 0n, fee1: 0n }, rewards: [{ index: 0, mint: koko, owed: 2_500_000n, decimals: 6, feeOnTransfer: false }] }, rp);
    const r = readers({ positions: { kind: 'ok', value: { positions: [w], unread: [] } }, checks: [claims(koko, 'KOKO')] });
    show(r);
    const row = await screen.findByTestId('range-position');
    await waitFor(() => expect(within(row).getByText('Rewards earned').parentElement).toHaveTextContent(`2.5 KOKO · ${koko}`));
    // Its whole address wraps onto a line of its own, never split mid-way at 390.
    expect(within(row).getByText('Rewards earned').nextElementSibling?.className).toContain('font-mono [overflow-wrap:anywhere]');
    // Its check is read with the positions' own tokens, in the one read.
    expect(vi.mocked(r.tokenSafety).mock.calls.some(([mints]) => mints.includes(koko))).toBe(true);
  });

  // The vault paused removal: the program brings nothing up to date, so a collect pays only the record's figures.
  it('with removal paused, the row says so, Collect is off while the record holds nothing, and it never says Collect pays in full', async () => {
    wallet.publicKey = ME;
    wallet.signTransaction = vi.fn();
    const rp = poolOn(tier(), { status: 1 << POOL_STATUS_BIT.decreaseLiquidity, rewards: REWARD });
    const owed = (n: number, rewards: WalletPosition['rewards']) => positionOf({ n, lower: -1200, upper: 1200, status: 'in-range', fees: { fee0: 0n, fee1: 0n }, rewards }, rp);
    show(
      readers({
        positions: {
          kind: 'ok',
          value: { positions: [owed(6, [{ index: 0, mint: BAYLA_MINT, owed: 48_200_000n, decimals: 6, feeOnTransfer: false }]), owed(7, null)], unread: [] },
        },
      }),
    );
    const rows = await screen.findAllByTestId('range-position');
    expect(within(rows[0]!).getByText('Rewards earned').parentElement).toHaveTextContent('48.2 BAYLA');
    expect(rows[0]!.textContent).toContain(PAUSED_TEXT.removal);
    await waitFor(() => expect((within(rows[0]!).getByRole('button', { name: 'Close' }) as HTMLButtonElement).disabled).toBe(false));
    expect((within(rows[0]!).getByRole('button', { name: 'Collect' }) as HTMLButtonElement).disabled).toBe(true);
    expect(rows[1]!.textContent).toContain('could not be worked out just now');
    expect(rows[1]!.textContent).not.toContain('Collect pays them in full all the same');
    expect((within(rows[1]!).getByRole('button', { name: 'Collect' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a reward coin that takes a fee out of each transfer: the row says less arrives', async () => {
    wallet.publicKey = ME;
    wallet.signTransaction = vi.fn();
    const rp = poolOn(tier(), { rewards: REWARD });
    const w = positionOf({ n: 6, lower: -1200, upper: 1200, status: 'in-range', fees: { fee0: 0n, fee1: 0n }, rewards: [{ index: 0, mint: BAYLA_MINT, owed: 48_200_000n, decimals: 6, feeOnTransfer: true }] }, rp);
    show(readers({ positions: { kind: 'ok', value: { positions: [w], unread: [] } } }));
    const row = await screen.findByTestId('range-position');
    expect(within(row).getByText('Rewards earned').parentElement).toHaveTextContent('48.2 BAYLA (BAYLA takes a fee out of each transfer, so less arrives)');
  });

  it('positions that did not read are said as unread, never as none', async () => {
    wallet.publicKey = ME;
    show(readers({ positions: { kind: 'unread', detail: 'down' } }));
    const card = await screen.findByTestId('range-positions');
    await waitFor(() => expect(card.textContent).toContain('Your positions could not be read just now. This does not mean you have none.'));
  });

  it('with LP’s switch off, no write code is fetched and nothing can be taken out', async () => {
    wallet.publicKey = ME;
    const rp = poolOn(tier());
    const load = show(readers({ positions: { kind: 'ok', value: { positions: [positionOf({ n: 4, lower: -1200, upper: 1200, status: 'in-range', fees: null }, rp)], unread: [] } } }), fakeApi(), 'off');
    const row = await screen.findByTestId('range-position');
    expect((within(row).getByRole('button', { name: 'Collect' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('range-positions').textContent).toContain('Collecting and taking out are not switched on here yet.');
    expect(load).not.toHaveBeenCalled();
  });
});

describe('the words', () => {
  it('carry no em dash', async () => {
    wallet.publicKey = ME;
    const rp = poolOn(tier());
    show(readers({ positions: { kind: 'ok', value: { positions: [positionOf({ n: 5, lower: -1200, upper: 1200, status: 'above', fees: null }, rp)], unread: [] } } }));
    await screen.findByTestId('range-position');
    const open = await screen.findByTestId('range-open');
    fireEvent.click(within(open).getByRole('button', { name: 'BAYLA only, above this pool’s price' }));
    expect(document.body.textContent).not.toContain('—');
  });
});

/** A built opening as the review shows it: the agreed split, both coins in. */
function openSummary(): RangeSummary {
  return {
    kind: 'range-open',
    nftMint: key(30),
    max: { token: 2_500_000n, quote: 800_000n },
    quoted: { token: 2_475_000n, quote: 792_000n },
    rentLamports: 9_375_120n,
    unwrapsWsol: true,
    notices: [],
    warnings: [],
    price: { state: 'agrees', pool: 0.0003, reference: 0.0003, diff: 0 },
    poolLine: {
      feeCeiling: null,
      pool: POOL, tokenMint: new PublicKey(BAYLA_MINT), tokenDecimals: 6, quote: SOL_QUOTE, tokenIsToken0: BAYLA_IS_0,
      tradeFeeRate: 10_000, venueShareRate: 160_000, protocolFeeRate: 104_000, fundFeeRate: 56_000,
      owner: PLATFORM_TREASURY_VAULT.toBase58(), fundOwner: WORKSHOP_WALLET.toBase58(),
    },
    range: { tickLower: TICK - 1_200, tickUpper: TICK + 1_200, minPrice: 0.00027, maxPrice: 0.00033, holds: 'both' },
  };
}

describe('the risks, beside the deposit and on the review', () => {
  it('the deposit has a Risks list: what the vault can do, its wait as read, no outside review; a band’s deposit never comes back', async () => {
    show(readers());
    const open = await screen.findByTestId('range-open');
    const risks = within(open).getByTestId('range-risks');
    expect(risks).toHaveTextContent(RANGE_RISK_SHORT);
    expect(risks).toHaveTextContent(/48 hours after both keys approve \(read on chain 2026‑11‑25\)/);
    expect(risks).toHaveTextContent(/switch off withdrawals, stop you collecting fees and rewards/);
    expect(risks).toHaveTextContent(/It can also switch off deposits or swaps on this pool/);
    expect(risks).toHaveTextContent(/replace the program/);
    expect(risks).toHaveTextContent(/Our changes to Raydium's program have no outside audit/);
    expect(risks).toHaveTextContent(/applies to positions already open in its pools/);
    expect(risks).toHaveTextContent(/Jupiter does not send trades to range pools/);
    // With range pools in the swap route, the site's own swap is where their trades come from.
    expect(risks).toHaveTextContent(/This site's own swap sends a trade to a range pool only when that pool pays the trader at least as much as Jupiter does/);
    // set_reward_params lets the vault lower a running reward's rate or move its end sooner, with
    // no 7-to-90-day floor; the rest goes back to whoever started it (collect_remaining_rewards).
    expect(risks).toHaveTextContent(/If a pool runs a reward, the team's vault can lower it or end it early\. Rewards not yet earned go back to whoever started it\./);
    const earns = screen.getByTestId('range-earns');
    expect(earns).toHaveTextContent(/A band of prices nobody has used yet also takes a deposit that never comes back, about 0\.072 SOL each/);
    expect(earns).not.toHaveTextContent(/refundable/);
    expect(earns).not.toHaveTextContent(/The range program is the venue’s own/);
  });

  it('a prepared opening shows the review with the risk lines above its rows', async () => {
    wallet.publicKey = ME;
    wallet.signTransaction = vi.fn();
    const api = fakeApi();
    vi.mocked(api.prepareRangeOpen).mockResolvedValue({ ok: true, prepared: prepared(openSummary()) });
    show(readers(), api);
    const open = await screen.findByTestId('range-open');
    fireEvent.click(within(open).getByRole('button', { name: 'Wide' }));
    fireEvent.change(within(open).getByLabelText(/How much BAYLA to put in/), { target: { value: '2.5' } });
    const review = await within(open).findByRole('button', { name: 'Review: open this position' });
    await waitFor(() => expect((review as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(review);
    const disclosure = await within(open).findByTestId('range-review-disclosure');
    expect(disclosure).toHaveTextContent(RANGE_RISK_SHORT);
    expect(disclosure).toHaveTextContent(/you could not take your money out until it switched them back on/);
    // The deposit's own Risks box, still on screen, does not say the review's lines a second time.
    const beside = within(open).getByTestId('range-risks');
    await waitFor(() => expect(beside).not.toHaveTextContent(RANGE_RISK_SHORT));
    expect(beside).not.toHaveTextContent(/Squads multisig/);
    expect(beside).toHaveTextContent(/Jupiter does not send trades to range pools/);
  });
});

// A coin pairs only with the coins ranked above it (quotesFor, as the Pools tab and the pool
// index). Offered a coin ranked below it, the pair's token is that other coin, and the opening
// card called both coins by the page's ticker: "BAYLA per BAYLA", "100,000 BAYLA and 19,218 BAYLA"
// for an amount of BRAINLET (law-25 read of #1040, 2026-11-09).
describe('which coins a token pairs with', () => {
  // The site's own coins; Another coin, after them, has its own tests.
  const pairedWith = async () =>
    within(await screen.findByRole('group', { name: 'Paired with' }))
      .getAllByRole('button')
      .map((b) => b.textContent)
      .filter((s) => s !== 'Another coin');

  it('BAYLA pairs with the coins ranked above it, SOL and USDC, never with an island coin below it', async () => {
    show(readers({ pools: { kind: 'ok', value: [] } }));
    expect(await pairedWith()).toEqual(['With SOL', 'With USDC']);
  });

  it('an island coin lower in the list pairs with every coin above it, BAYLA included', async () => {
    show(readers({ pools: { kind: 'ok', value: [] } }), fakeApi(), 'on', `/range-pools?mint=${BRAINLET_QUOTE.mint}`);
    expect(await pairedWith()).toEqual(['With SOL', 'With USDC', 'With BAYLA', 'With BOBO', 'With SOY']);
  });

  it('a link to SOL, which no coin outranks, shows BAYLA and says why, instead of a page with nothing to pair', async () => {
    show(readers({ pools: { kind: 'ok', value: [] } }), fakeApi(), 'on', `/range-pools?mint=${SOL_QUOTE.mint}`);
    const card = await screen.findByTestId('range-pools');
    expect(card).toHaveTextContent('That is SOL itself.');
    expect(card).toHaveTextContent('Showing BAYLA.');
    expect(await pairedWith()).toEqual(['With SOL', 'With USDC']);
  });
});

describe('picking the token (owner, 2026-11-11: the page was BAYLA only, with no way to pick another coin)', () => {
  const tokenGroup = async () => screen.findByRole('group', { name: 'Token' });
  // The site's own coins; Another coin, after them, has its own tests.
  const pairedWith = async () =>
    within(await screen.findByRole('group', { name: 'Paired with' }))
      .getAllByRole('button')
      .map((b) => b.textContent)
      .filter((s) => s !== 'Another coin');
  const askedPair = (r: RangeReaders, mint: string) => (r.pairPools as ReturnType<typeof vi.fn>).mock.calls.some((c) => c[0] === mint);

  it('offers the island’s Solana coins by name, by a press, BAYLA lit by default', async () => {
    show(readers({ pools: { kind: 'ok', value: [] } }));
    const chips = within(await tokenGroup()).getAllByRole('button');
    expect(chips.map((b) => b.textContent)).toEqual(['BAYLA', 'BOBO', 'SOY', 'BRAINLET', 'RIZZ']);
    expect(chips.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent)).toEqual(['BAYLA']);
  });

  it('a press reads that coin’s pools and pairs it as a link would, starting on SOL', async () => {
    const r = readers({ pools: { kind: 'ok', value: [] } });
    show(r);
    fireEvent.click(within(await screen.findByRole('group', { name: 'Paired with' })).getByRole('button', { name: 'With USDC' }));
    fireEvent.click(within(await tokenGroup()).getByRole('button', { name: 'BRAINLET' }));
    expect(await pairedWith()).toEqual(['With SOL', 'With USDC', 'With BAYLA', 'With BOBO', 'With SOY']);
    await waitFor(() => expect(askedPair(r, BRAINLET_QUOTE.mint)).toBe(true));
    expect(within(await screen.findByRole('group', { name: 'Paired with' })).getByRole('button', { name: 'With SOL' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(await tokenGroup()).getByRole('button', { name: 'BRAINLET' })).toHaveAttribute('aria-pressed', 'true');
    expect(r.freezeAuthority).toHaveBeenCalledWith(BRAINLET_QUOTE.mint);
  });

  it('from a link to another coin, the BAYLA button goes back to BAYLA', async () => {
    show(readers({ pools: { kind: 'ok', value: [] } }), fakeApi(), 'on', `/range-pools?mint=${BRAINLET_QUOTE.mint}`);
    expect(await pairedWith()).toEqual(['With SOL', 'With USDC', 'With BAYLA', 'With BOBO', 'With SOY']);
    fireEvent.click(within(await tokenGroup()).getByRole('button', { name: 'BAYLA' }));
    await waitFor(async () => expect(await pairedWith()).toEqual(['With SOL', 'With USDC']));
  });

  it('any other coin by its mint address: read and named by its own ticker, with its whole address', async () => {
    const other = key(72).toBase58();
    const r = readers({ pools: { kind: 'ok', value: [] }, checks: [claims(other, 'CRYING')] });
    show(r);
    fireEvent.change(await screen.findByLabelText('Or any token’s mint address'), { target: { value: ` ${other} ` } });
    fireEvent.click(screen.getByRole('button', { name: 'Show its pools' }));
    await waitFor(() => expect(askedPair(r, other)).toBe(true));
    const card = await screen.findByTestId('range-pools');
    await waitFor(() => expect(card).toHaveTextContent('CRYING'));
    expect(card).toHaveTextContent(other);
    expect(await pairedWith()).toEqual(['With SOL', 'With USDC', 'With BAYLA', 'With BOBO', 'With SOY', 'With BRAINLET', 'With RIZZ']);
    expect(within(await tokenGroup()).getAllByRole('button').filter((b) => b.getAttribute('aria-pressed') === 'true')).toEqual([]);
  });

  it('a name, or SOL itself, is refused in words at the box and nothing is read for it', async () => {
    const r = readers({ pools: { kind: 'ok', value: [] } });
    show(r);
    const box = await screen.findByLabelText('Or any token’s mint address');
    fireEvent.change(box, { target: { value: 'BOBO' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show its pools' }));
    expect(await screen.findByText('That does not look like a Solana address.')).toBeInTheDocument();
    expect(box).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(box, { target: { value: SOL_QUOTE.mint } });
    expect(screen.queryByText('That does not look like a Solana address.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show its pools' }));
    expect(await screen.findByText(/That is SOL itself\./)).toBeInTheDocument();
    expect((r.pairPools as ReturnType<typeof vi.fn>).mock.calls.every((c) => c[0] === BAYLA_MINT)).toBe(true);
    expect(await pairedWith()).toEqual(['With SOL', 'With USDC']);
  });

  // The dashboard's range rows link to their own pair (roadmap item 18, PR #1454 review): a
  // BRAINLET / USDC position opens BRAINLET / USDC, not BRAINLET / SOL.
  it('a link that names the pairing coin opens that pair', async () => {
    const r = readers({ pools: { kind: 'ok', value: [] } });
    show(r, fakeApi(), 'on', `/range-pools?mint=${BRAINLET_QUOTE.mint}&quote=${USDC_QUOTE.mint}`);
    expect(within(await screen.findByRole('group', { name: 'Paired with' })).getByRole('button', { name: 'With USDC' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect((r.pairPools as ReturnType<typeof vi.fn>).mock.calls.some((c) => c[0] === BRAINLET_QUOTE.mint && c[1] === USDC_QUOTE.mint)).toBe(true));
  });

  it('a link naming a coin the token does not pair with starts on SOL, as one naming none does', async () => {
    // BAYLA pairs with SOL and USDC only: BRAINLET ranks below it.
    show(readers({ pools: { kind: 'ok', value: [] } }), fakeApi(), 'on', `/range-pools?mint=${BAYLA_MINT}&quote=${BRAINLET_QUOTE.mint}`);
    expect(await pairedWith()).toEqual(['With SOL', 'With USDC']);
    expect(within(await screen.findByRole('group', { name: 'Paired with' })).getByRole('button', { name: 'With SOL' })).toHaveAttribute('aria-pressed', 'true');
  });

  // PR #1454 review: from a linked BRAINLET / USDC, a press for BAYLA showed BAYLA / SOL but kept
  // `&quote=USDC`, so a reload opened BAYLA / USDC.
  it('a press for another token drops the linked pairing coin from the address', async () => {
    show(readers({ pools: { kind: 'ok', value: [] } }), fakeApi(), 'on', `/range-pools?mint=${BRAINLET_QUOTE.mint}&quote=${USDC_QUOTE.mint}`);
    fireEvent.click(within(await tokenGroup()).getByRole('button', { name: 'BAYLA' }));
    await waitFor(() => expect(where().has('mint')).toBe(false));
    expect(where().has('quote')).toBe(false);
    expect(within(await screen.findByRole('group', { name: 'Paired with' })).getByRole('button', { name: 'With SOL' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('a press for another pairing coin drops the linked one too, and keeps the token', async () => {
    show(readers({ pools: { kind: 'ok', value: [] } }), fakeApi(), 'on', `/range-pools?mint=${BRAINLET_QUOTE.mint}&quote=${USDC_QUOTE.mint}`);
    fireEvent.click(within(await screen.findByRole('group', { name: 'Paired with' })).getByRole('button', { name: 'With SOL' }));
    await waitFor(() => expect(where().has('quote')).toBe(false));
    expect(where().get('mint')).toBe(BRAINLET_QUOTE.mint);
    expect(within(await screen.findByRole('group', { name: 'Paired with' })).getByRole('button', { name: 'With SOL' })).toHaveAttribute('aria-pressed', 'true');
  });

  // PR #1454 review: the coin was picked once, at mount, so Back to the linked address showed
  // BRAINLET with SOL while the address said USDC.
  it('Back to a linked pair opens that pair again, its pairing coin with it', async () => {
    const r = readers({ pools: { kind: 'ok', value: [] } });
    show(r, fakeApi(), 'on', `/range-pools?mint=${BRAINLET_QUOTE.mint}&quote=${USDC_QUOTE.mint}`);
    fireEvent.click(within(await tokenGroup()).getByRole('button', { name: 'BAYLA' }));
    await waitFor(() => expect(where().has('mint')).toBe(false));
    act(() => go!(-1));
    await waitFor(() => expect(where().get('quote')).toBe(USDC_QUOTE.mint));
    expect(within(await screen.findByRole('group', { name: 'Paired with' })).getByRole('button', { name: 'With USDC' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect((r.pairPools as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.slice(0, 2)).toEqual([BRAINLET_QUOTE.mint, USDC_QUOTE.mint]));
  });

  it('the old "Back to BAYLA" link is gone: the BAYLA button does it', async () => {
    show(readers({ pools: { kind: 'ok', value: [] } }), fakeApi(), 'on', `/range-pools?mint=${BRAINLET_QUOTE.mint}`);
    await tokenGroup();
    expect(screen.queryByRole('button', { name: 'Back to BAYLA' })).toBeNull();
  });
});

// Owner, 2026-12-15: any token with any token. The chips are this site's own coins; any other
// coin is chosen under Another coin by its address, never a chip of its own, and named by its
// own ticker with its whole address. Where their pool is read, and from whose page it is
// opened, is the side rule's (outsideCoin.ts `choosePair`).
describe('Another coin: a range pool of two coins off the list', () => {
  const group = async () => screen.findByRole('group', { name: 'Paired with' });
  const buttons = async () => within(await group()).getAllByRole('button').map((b) => b.textContent);
  const lit = async () => within(await group()).getAllByRole('button').filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent);
  const another = async () => within(await group()).getByRole('button', { name: 'Another coin' });
  const box = () => screen.findByLabelText('The other coin’s mint address');
  const use = async (text: string) => {
    fireEvent.change(await box(), { target: { value: text } });
    fireEvent.click(screen.getByRole('button', { name: 'Use it' }));
  };
  const asked = (r: RangeReaders, a: string, b: string) => vi.mocked(r.pairPools).mock.calls.some((c) => c[0] === a && c[1] === b);
  // Both classic: the lower address prices their pool (quotes.ts `outsideSideOf`).
  const LOW = key(72).toBase58();
  const HIGH = key(73).toBase58();
  const ALL_CHIPS = ['With SOL', 'With USDC', 'With BAYLA', 'With BOBO', 'With SOY', 'With BRAINLET', 'With RIZZ'];
  /** A token check that read the mint too: classic, 6 decimals, no authorities. */
  const read = (mint: string, symbol: string, f: Partial<MintFacts> = {}): TokenSafety => ({
    kind: 'read', mint, verdict: 'ok', blocks: [], warnings: [], name: symbol, symbol, metadataSource: 'metaplex',
    facts: { program: 'spl-token', mintAuthority: null, freezeAuthority: null, supply: 10n ** 15n, decimals: 6, isInitialized: true, extensions: [], metadataPointer: null, tokenMetadata: null, transferFee: null, ...f },
  });
  const CHECKS = [read(HIGH, 'CRYING'), read(LOW, 'PEPE')];
  /** PEPE as the page reads it, the pairing coin of a pool of CRYING and PEPE. */
  const PEPE: QuoteCoin = { mint: LOW, symbol: 'PEPE', decimals: 6, native: false, program: TOKEN_PROGRAM, risk: null, outside: true };
  function outsidePool(config: AmmConfigView): RangePool {
    const data = encodePool({
      ammConfig: CONFIG, mint0: key(72), mint1: key(73), vault0: key(5), vault1: key(6), observation: key(7),
      decimals0: 6, decimals1: 6, tickSpacing: 120, liquidity: 10n ** 12n, sqrtPriceX64: 1n << 64n, tickCurrent: 0,
    });
    return { pool: decodePoolState(POOL.toBase58(), data)!, config };
  }
  /** Both coins at the same price: the market agrees with a pool at 1 PEPE per CRYING. */
  const EVEN: OutsidePrice = { kind: 'ok', solPerToken: 0.01, source: 'Jupiter' };

  it('comes after the site’s own coins, and opens a box for any coin’s address; nothing is read until one is given', async () => {
    show(readers({ pools: { kind: 'ok', value: [] } }));
    expect(await buttons()).toEqual(['With SOL', 'With USDC', 'Another coin']);
    await waitFor(() => expect(screen.getByTestId('range-pools').textContent).toContain('No range pool for BAYLA with SOL yet.'));
    fireEvent.click(await another());
    expect(await lit()).toEqual(['Another coin']);
    expect(await box()).toHaveValue('');
    await waitFor(() => expect(screen.queryByText(/No range pool for/)).toBeNull());
    expect(screen.queryByTestId('range-create')).toBeNull();
  });

  it('a coin that prices the pool: read with the token, named by its ticker and whole address, its pools read; never a chip of its own', async () => {
    const r = readers({ pools: { kind: 'ok', value: [] }, checks: CHECKS, market: EVEN });
    show(r, fakeApi(), 'on', `/range-pools?mint=${HIGH}`);
    fireEvent.click(await another());
    await use(` ${LOW} `);
    await waitFor(() => expect(where().get('quote')).toBe(LOW));
    await waitFor(() => expect(asked(r, HIGH, LOW)).toBe(true));
    expect((await screen.findByText('PEPE address')).closest('[data-ui-row]')).toHaveTextContent(LOW);
    expect(await box()).toHaveValue(LOW);
    expect(await lit()).toEqual(['Another coin']);
    expect(await buttons()).toEqual([...ALL_CHIPS, 'Another coin']);
    await waitFor(() => expect(screen.getByTestId('range-pools').textContent).toContain('No range pool for CRYING with PEPE yet.'));
    expect((await screen.findByTestId('range-create')).textContent).toContain(`PEPE · ${LOW}`);
  });

  it('a link naming a coin off the list opens it under Another coin, its box keeping the address (the dashboard’s rows)', async () => {
    const r = readers({ pools: { kind: 'ok', value: [] }, checks: CHECKS });
    show(r, fakeApi(), 'on', `/range-pools?mint=${HIGH}&quote=${LOW}`);
    expect(await lit()).toEqual(['Another coin']);
    expect(await box()).toHaveValue(LOW);
    await waitFor(() => expect(asked(r, HIGH, LOW)).toBe(true));
  });

  it('the token itself prices their pool: the visitor is sent to the other coin’s page, with this token as its pairing coin; no pool is read here', async () => {
    const r = readers({ pools: { kind: 'ok', value: [] }, checks: CHECKS });
    show(r, fakeApi(), 'on', `/range-pools?mint=${LOW}`);
    fireEvent.click(await another());
    await use(HIGH);
    const there = await screen.findByTestId('range-there');
    expect(there).toHaveTextContent(`opened from CRYING’s page (${HIGH})`);
    expect(within(there).getByRole('link', { name: 'Go to CRYING’s page' })).toHaveAttribute('href', `/range-pools?mint=${HIGH}&quote=${LOW}`);
    expect(asked(r, LOW, HIGH)).toBe(false);
    expect(screen.queryByTestId('range-create')).toBeNull();
  });

  it('a coin that keeps back part of every transfer never prices a pool: said at the box, and nothing read', async () => {
    const newer = { program: 'token-2022' as const };
    const r = readers({ pools: { kind: 'ok', value: [] }, checks: [read(HIGH, 'CRYING', newer), read(LOW, 'PEPE', { ...newer, extensions: [EXTENSION.TransferFeeConfig] })] });
    show(r, fakeApi(), 'on', `/range-pools?mint=${HIGH}`);
    fireEvent.click(await another());
    await use(LOW);
    expect(await screen.findByText(/PEPE keeps back part of every transfer, so this site never prices a pool in it/)).toBeInTheDocument();
    expect(asked(r, HIGH, LOW)).toBe(false);
    expect(screen.queryByTestId('range-create')).toBeNull();
  });

  it('a listed coin this token does not pair with sends the visitor to its page, and the address drops a coin it named before', async () => {
    show(readers({ pools: { kind: 'ok', value: [] }, checks: CHECKS }), fakeApi(), 'on', `/range-pools?quote=${LOW}`);
    expect(await box()).toHaveValue(LOW);
    await use(BRAINLET_QUOTE.mint);
    await waitFor(() => expect(where().has('quote')).toBe(false));
    const there = await screen.findByTestId('range-there');
    expect(within(there).getByRole('link', { name: 'Go to BRAINLET’s page' })).toHaveAttribute('href', `/range-pools?mint=${BRAINLET_QUOTE.mint}&quote=${BAYLA_MINT}`);
  });

  it('in the box, one of this token’s own coins is its chip; the token itself, or a name, is refused there', async () => {
    show(readers({ pools: { kind: 'ok', value: [] } }));
    fireEvent.click(await another());
    await use('BOBO');
    expect(await screen.findByText('That does not look like a Solana address.')).toBeInTheDocument();
    await use(BAYLA_MINT);
    expect(await screen.findByText('That is this token itself. Paste the other coin.')).toBeInTheDocument();
    await use(USDC_QUOTE.mint);
    await waitFor(async () => expect(await lit()).toEqual(['With USDC']));
    expect(screen.queryByTestId('range-another')).toBeNull();
  });

  it('a chip press leaves Another coin and drops its coin from the address', async () => {
    show(readers({ pools: { kind: 'ok', value: [] }, checks: CHECKS }), fakeApi(), 'on', `/range-pools?mint=${HIGH}&quote=${LOW}`);
    expect(await lit()).toEqual(['Another coin']);
    fireEvent.click(within(await group()).getByRole('button', { name: 'With SOL' }));
    await waitFor(() => expect(where().has('quote')).toBe(false));
    expect(await lit()).toEqual(['With SOL']);
    expect(screen.queryByTestId('range-another')).toBeNull();
  });

  it('Review of a new pool hands the builder the coin as the page read it, to read again', async () => {
    wallet.publicKey = ME;
    wallet.signTransaction = vi.fn();
    const api = fakeApi();
    show(readers({ pools: { kind: 'ok', value: [] }, checks: CHECKS, market: EVEN }), api, 'on', `/range-pools?mint=${HIGH}&quote=${LOW}`);
    const card = await screen.findByTestId('range-create');
    await waitFor(() => expect((within(card).getByLabelText(/Opening price/) as HTMLInputElement).value).toBe('1'));
    fireEvent.click(await within(card).findByRole('button', { name: 'Wide' }));
    fireEvent.change(within(card).getByLabelText(/How much CRYING to put in/), { target: { value: '2.5' } });
    const review = await within(card).findByRole('button', { name: 'Review: open the pool and your position' });
    await waitFor(() => expect((review as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(review);
    await waitFor(() => expect(api.prepareRangeCreate).toHaveBeenCalledTimes(1));
    const args = vi.mocked(api.prepareRangeCreate).mock.calls[0]![4];
    expect([args.tokenMint.toBase58(), args.coinMint.toBase58()]).toEqual([HIGH, LOW]);
    expect(args.shownCoin).toEqual(PEPE);
  });

  it('Review of a position in their pool hands the builder the coin as the page read it', async () => {
    wallet.publicKey = ME;
    wallet.signTransaction = vi.fn();
    const api = fakeApi();
    show(readers({ pools: { kind: 'ok', value: [outsidePool(tier())] }, checks: CHECKS, market: EVEN }), api, 'on', `/range-pools?mint=${HIGH}&quote=${LOW}`);
    const open = await screen.findByTestId('range-open');
    fireEvent.click(await within(open).findByRole('button', { name: 'Wide' }));
    fireEvent.change(within(open).getByLabelText(/How much CRYING to put in/), { target: { value: '2.5' } });
    const review = await within(open).findByRole('button', { name: 'Review: open this position' });
    await waitFor(() => expect((review as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(review);
    await waitFor(() => expect(api.prepareRangeOpen).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.prepareRangeOpen).mock.calls[0]![4].shownCoin).toEqual(PEPE);
  });

  it('a position in their pool is named by the coin read with it, its whole address beside it, and Collect and Close hand the builder that coin', async () => {
    wallet.publicKey = ME;
    wallet.signTransaction = vi.fn();
    const api = fakeApi();
    const w = { ...positionOf({ n: 1, lower: -1_200, upper: 1_200, status: 'in-range', fees: { fee0: 5_000_000n, fee1: 7_000_000n } }, outsidePool(tier())), coin: PEPE };
    show(readers({ positions: { kind: 'ok', value: { positions: [w], unread: [] } }, checks: CHECKS }), api);
    const row = await screen.findByTestId('range-position');
    await waitFor(() => expect(row.textContent).toContain('CRYING with PEPE'));
    expect(within(row).getByText('PEPE address').closest('[data-ui-row]')).toHaveTextContent(LOW);
    const claim = within(row).getByRole('button', { name: 'Collect' });
    await waitFor(() => expect((claim as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(claim);
    await waitFor(() => expect(api.prepareRangeRemove).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.prepareRangeRemove).mock.calls[0]![3].shownCoin).toEqual(PEPE);
  });
});
