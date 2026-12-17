import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TickMath } from '@uniswap/v3-sdk';
import { decodeFunctionData, erc20Abi, formatUnits } from 'viem';
import { holdPress, tapPress } from '../../test/holdPress';
import { expectTold, figure } from '../../test/tell';

// The section shows only with every address set: fake ones, which are not contracts.
vi.mock('../../lib/chains/hyperEvmDeployment', () => ({
  HYPEREVM_DEPLOYMENT: {
    factory: '0x1000000000000000000000000000000000000001',
    positionManager: '0x1000000000000000000000000000000000000002',
    quoterV2: '0x1000000000000000000000000000000000000003',
    universalRouter: '0x1000000000000000000000000000000000000004',
    feeAdapter: '0x1000000000000000000000000000000000000005',
    treasury: '0x1000000000000000000000000000000000000006',
    siteFeeBps: 30,
  },
}));

const OWNER = '0x7000000000000000000000000000000000000007' as const;
type Step = { label: string; tx: () => Promise<{ to: string; data: `0x${string}`; value: bigint } | null> };

/** A pretend chain and wallet. Nothing here is a contract, and nothing is sent: the steps a form asks for are kept. */
const world = {
  pools: { status: 'unread' } as unknown,
  balances: {} as Record<string, bigint | null>,
  allowance: 0n as bigint | 'fails',
  positions: [] as readonly { id: bigint; tickLower: number; tickUpper: number; liquidity: bigint }[],
  connected: true,
  runs: [] as Step[][],
  send: { kind: 'idle' } as { kind: string; message?: string; hash?: string; unsure?: true },
  receipt: null as { status: 'success' | 'reverted'; transactionHash: string } | null,
};

const client = {
  getTransactionReceipt: async () => world.receipt,
  readContract: async () => {
    if (world.allowance === 'fails') throw new Error('rate limited');
    return world.allowance;
  },
  simulateContract: async () => ({ result: [5_000_000_000_000_000n, 200_000n] }),
  multicall: async ({ contracts }: { contracts: { functionName: string; args?: readonly unknown[] }[] }) =>
    contracts.map((c) => {
      const ok = (result: unknown) => ({ status: 'success' as const, result });
      if (c.functionName === 'balanceOf') return ok(BigInt(world.positions.length));
      if (c.functionName === 'tokenOfOwnerByIndex') return ok(world.positions[Number(c.args![1])]!.id);
      const p = world.positions.find((x) => x.id === c.args![0])!;
      return ok([0n, '0x', WHYPE, USDC, 3000, p.tickLower, p.tickUpper, p.liquidity, 0n, 0n, 0n, 0n]);
    }),
};
vi.mock('./useHyperEvm', () => ({
  asReader: (c: unknown) => c,
  useHyperEvmClient: () => client,
  useBalance: (t: { symbol: string; isNative?: boolean } | null) => (t ? (world.balances[t.isNative ? 'HYPE' : t.symbol] ?? null) : null),
  usePools: () => ({ state: world.pools, reload: () => {} }),
  useHyperEvmSend: () => ({
    state: world.send, reset: () => { world.send = { kind: 'idle' }; }, onChain: true, switchToHyperEvm: async () => {}, address: world.connected ? OWNER : undefined, isConnected: world.connected,
    run: async (steps: Step[]) => {
      world.runs.push(steps);
      return true;
    },
  }),
}));
vi.mock('@rainbow-me/rainbowkit', () => ({
  ConnectButton: { Custom: ({ children }: { children: (p: { openConnectModal: () => void; mounted: boolean }) => unknown }) => children({ openConnectModal: () => {}, mounted: true }) },
}));
vi.mock('../../lib/solana/lp/fieldStore', async (real) => ({ ...(await real<object>()), publishFieldPools: vi.fn() }));

import HyperEvmPoolsSection, { UNSURE_RECHECK_MS } from './HyperEvmPoolsSection';
import { HYPEREVM_TOKENS, WHYPE, hyperEvmVenue } from '../../lib/chains/hyperEvm';
import { addTx, collectTx, pairedAmount, rangeTicks, removeTx } from '../../lib/hyperevm/positions';
import type { V3Pool } from '../../lib/hyperevm/pools';
import { publishFieldPools } from '../../lib/solana/lp/fieldStore';

const coin = (s: string) => HYPEREVM_TOKENS.find((t) => t.symbol === s)!;
const USDC = coin('USDC').address;
/** One WHYPE is about 40 USDC. */
const TICK = -239_400;
const POOL: V3Pool = {
  address: '0x3000000000000000000000000000000000000003', token0: coin('WHYPE'), token1: coin('USDC'), fee: 3000, tickSpacing: 60,
  sqrtPriceX96: BigInt(TickMath.getSqrtRatioAtTick(TICK).toString()), tick: TICK, liquidity: 10n ** 15n, reserve0: 5n * 10n ** 18n, reserve1: 200_000_000n, venueShare0: 6, venueShare1: 6,
};
const WIDE = rangeTicks(POOL, 'wide')!;
const E18 = 10n ** 18n;

const show = (onSheet = false) => render(<MemoryRouter><HyperEvmPoolsSection onSheet={onSheet} /></MemoryRouter>);
const box = (i: 0 | 1) => screen.getByTestId(`hyperevm-add-amount-${i}`) as HTMLInputElement;
const built = (steps: Step[]) => Promise.all(steps.map((s) => s.tx()));

beforeEach(() => {
  cleanup();
  vi.spyOn(Date, 'now').mockReturnValue(1_780_000_000_000);
  vi.mocked(publishFieldPools).mockClear();
  Object.assign(world, {
    pools: { status: 'ready', pools: [POOL] }, balances: { HYPE: 3n * E18, WHYPE: 1n * E18, USDC: 100_000_000n }, allowance: 10n ** 30n, positions: [], connected: true, runs: [],
    send: { kind: 'idle' }, receipt: null,
  });
});

describe('the HyperEVM pools section, when the chain does not answer', () => {
  beforeEach(() => {
    world.pools = { status: 'unread' };
  });

  it('says the pools and the positions were not read, and never keeps saying "reading" or "none"', () => {
    show();
    expectTold(screen.getByTestId('lp-all-pools'), 'HyperEVM pools not read. Trying again', /could not be read just now/);
    expectTold(screen.getByTestId('lp-positions'), 'Your positions were not read', /could not be read just now/);
    expect(screen.queryByText(/Reading your positions/)).toBeNull();
    expect(screen.queryByTestId('lp-all-pools-none')).toBeNull();
    expect(screen.queryByTestId('lp-positions-none')).toBeNull();
  });

  it('offers no opening while no pool opener is deployed, and still says only the venue opens pools, and why', () => {
    show();
    expect(screen.queryByTestId('hyperevm-open')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open a pool' })).toBeNull();
    expectTold(screen.getByTestId('lp-all-pools'), 'Only the venue opens pools on HyperEVM', /4\.6 million gas/);
  });
});

describe('the list', () => {
  it('says what each pool pays its providers and the venue, and an earn line over it all', () => {
    show();
    const row = screen.getByTestId('lp-all-pools-row');
    expectTold(row, 'Providers earn 0.25%, venue 0.05%', /read from the pool itself/);
    expect(row).toHaveTextContent('Holds 5 WHYPE and 200 USDC');
    expect(screen.getByTestId('lp-earn-line')).toHaveTextContent('You earn fees while the price is in your range. Venue: 1/6 of them.');
  });

  it.each([[6, 4, '1/6 to 1/4'], [0, 4, 'up to 1/4']])('the earn line covers pools that pay the venue differently (%i and %i)', (a, b, says) => {
    world.pools = { status: 'ready', pools: [{ ...POOL, venueShare0: a, venueShare1: a }, { ...POOL, address: '0x3000000000000000000000000000000000000004', venueShare0: b, venueShare1: b }] };
    show();
    expect(screen.getByTestId('lp-earn-line')).toHaveTextContent(`Venue: ${says} of them.`);
  });

  it('hands its pools to the page\'s tank farm, with no dollars, and takes them back when it leaves; the home\'s module hands none', () => {
    const page = show(true);
    expect(publishFieldPools).toHaveBeenLastCalledWith([{ address: POOL.address, tokenMint: POOL.address, name: 'WHYPE/USDC', usd: null, stocked: true }]);
    page.unmount();
    expect(publishFieldPools).toHaveBeenLastCalledWith(null);
    vi.mocked(publishFieldPools).mockClear();
    show().unmount();
    expect(publishFieldPools).not.toHaveBeenCalled();
  });
});

// The wait for a receipt gave up: the add may still land, and the same add again would put the money in twice.
describe('a send the chain never answered', () => {
  const HASH = `0x${'ab'.repeat(32)}`;
  const unsure = () => { world.send = { kind: 'failed', message: 'could not be confirmed', hash: HASH, unsure: true }; };
  const full = () => fireEvent.change(box(1), { target: { value: '100' } });

  it('turns every send off until the person says they looked, with a link to look at', async () => {
    unsure();
    const { rerender } = show();
    full();
    expect(await screen.findByTestId('hyperevm-add-off')).toHaveTextContent('Check your last one first');
    expect(screen.queryByTestId('hyperevm-add-send')).toBeNull();
    const notice = screen.getByTestId('hyperevm-unsure');
    expectTold(notice, 'Not confirmed yet: it may still land', /could do it twice/);
    expect(within(notice).getByText('See it on HyperEVMScan')).toHaveAttribute('href', expect.stringContaining(HASH));
    fireEvent.click(within(notice).getByRole('button', { name: 'I checked: it did not go through' }));
    rerender(<MemoryRouter><HyperEvmPoolsSection /></MemoryRouter>);
    expect(screen.queryByTestId('hyperevm-unsure')).toBeNull();
    expect(await screen.findByTestId('hyperevm-add-send')).toBeEnabled();
  });

  it('keeps looking, and once it landed the form is empty and free again', async () => {
    vi.useFakeTimers();
    try {
      unsure();
      show();
      full();
      await act(() => vi.advanceTimersByTimeAsync(UNSURE_RECHECK_MS));
      expect(screen.getByTestId('hyperevm-unsure')).toBeInTheDocument();
      expect(box(1).value).toBe('100');
      world.receipt = { status: 'success', transactionHash: HASH };
      await act(() => vi.advanceTimersByTimeAsync(UNSURE_RECHECK_MS));
      expect(screen.queryByTestId('hyperevm-unsure')).toBeNull();
      expect(box(1).value).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('an amount is what was typed, or it is nothing', () => {
  it('a pasted "1,000" is refused, not read as 1; a decimal comma is a point', () => {
    show();
    fireEvent.change(box(1), { target: { value: '1,000' } });
    expect(screen.getByTestId('hyperevm-add-off')).toHaveTextContent('Enter an amount');
    expect(screen.getByText('Digits only, up to 6 decimals')).toBeInTheDocument();
    expect(box(0).value).toBe('');
    fireEvent.change(box(1), { target: { value: '' } });
    fireEvent.change(box(1), { target: { value: '1,5' } });
    expect(box(1).value).toBe('1.5');
  });

  it('a balance that was not read holds the add, and is not "not enough"', () => {
    world.balances.USDC = null;
    show();
    fireEvent.change(box(1), { target: { value: '5' } });
    expect(screen.getByTestId('hyperevm-add-off')).toHaveTextContent('USDC balance not read yet');
  });

  it('a pool whose two directions pay the venue differently shows the least you keep and the most it takes', () => {
    world.pools = { status: 'ready', pools: [{ ...POOL, venueShare0: 10, venueShare1: 4 }] };
    show();
    expect(figure(screen.getByTestId('hyperevm-add'), 'Providers earn')).toContain('at least 0.225%');
    expect(figure(screen.getByTestId('hyperevm-add'), 'Venue keeps')).toContain('up to 0.075%');
  });
});

describe('adding liquidity', () => {
  it('a pour fills both boxes with the amounts the range takes, the SDK\'s own', () => {
    show();
    fireEvent.change(screen.getByLabelText('HYPE level'), { target: { value: '50' } });
    const put = BigInt(Math.round(Number(box(0).value) * 1e6)) * 10n ** 12n;
    expect(put).toBeGreaterThan(0n);
    expect(box(1).value).toBe(formatUnits(pairedAmount(POOL, WIDE, 0, put)!.amount1, 6));
  });

  it('a full pour is the most both balances allow, HYPE for the network fee kept back, and can be sent', async () => {
    show();
    fireEvent.change(screen.getByLabelText('USDC level'), { target: { value: '100' } });
    const most = pairedAmount(POOL, WIDE, 1, 100_000_000n)!;
    expect(box(1).value).toBe('100');
    expect(box(0).value).toBe(formatUnits(most.amount0, 18));
    expect(await screen.findByTestId('hyperevm-add-send')).toBeEnabled();
    cleanup();
    show(); // poured from the other tap, it is still the USDC that runs out: typed on that side, to its last unit
    fireEvent.change(screen.getByLabelText('HYPE level'), { target: { value: '100' } });
    expect([box(0).value, box(1).value]).toEqual([formatUnits(most.amount0, 18), '100']);
    cleanup();
    world.balances.USDC = 10n ** 12n; // now the HYPE runs out first
    show();
    fireEvent.change(screen.getByLabelText('HYPE level'), { target: { value: '100' } });
    expect(box(0).value).toBe('2.99');
    cleanup();
    // The other way round, a 6 decimal coin against 18: poured from that coin's tap, the HYPE that runs out is still typed to its last unit.
    const test = { ...coin('USDC'), address: '0x1100000000000000000000000000000000000011' as const, symbol: 'TEST' };
    const sqrt = BigInt(TickMath.getSqrtRatioAtTick(-TICK).toString());
    world.pools = { status: 'ready', pools: [{ ...POOL, token0: test, token1: coin('WHYPE'), sqrtPriceX96: sqrt, tick: -TICK }] };
    world.balances.TEST = 10n ** 12n;
    show();
    fireEvent.change(screen.getByLabelText('TEST level'), { target: { value: '100' } });
    expect(box(1).value).toBe('2.99');
  });

  it('a tap sends nothing; a hold sends once: both approvals it may need, then the same add as ever', async () => {
    show();
    fireEvent.change(box(0), { target: { value: '1' } });
    const button = await screen.findByTestId('hyperevm-add-send');
    // The SDK's own two amounts, cut down as everywhere: a unit under the 1 typed.
    expect(screen.getByTestId('hyperevm-add-lines')).toHaveTextContent('HYPE in, at most0.999999USDC in, at most63.9186');
    await tapPress(button);
    expect(world.runs).toHaveLength(0);
    await holdPress(button);
    await waitFor(() => expect(world.runs).toHaveLength(1));
    const steps = world.runs[0]!;
    expect(steps.map((s) => s.label)).toEqual(['Allow the position manager to take WHYPE', 'Allow the position manager to take USDC', 'Open the position']);
    const amounts = pairedAmount(POOL, WIDE, 0, E18)!;
    const { to, data, value } = addTx({ venue: hyperEvmVenue()!, pool: POOL, ...WIDE, ...amounts, recipient: OWNER, slippageBps: 50, deadline: 1_780_001_200n, useHype: true });
    // HYPE needs no approval, and USDC already has one.
    expect(await built(steps)).toEqual([null, null, expect.objectContaining({ to, data, value })]);
    expect(await screen.findByTestId('hyperevm-add-landed')).toHaveTextContent('You\'re in.');
  });

  it('a coin the manager may not take yet is a tap of its own first, for exactly the amount; then the hold', async () => {
    world.allowance = 0n;
    show();
    fireEvent.change(box(0), { target: { value: '1' } });
    const approve = await screen.findByTestId('hyperevm-add-approve');
    expect(approve).toHaveTextContent('Approve USDC');
    expect(screen.queryByTestId('hyperevm-add-send')).toBeNull();
    fireEvent.click(approve);
    await waitFor(() => expect(world.runs).toHaveLength(1));
    const [tx] = await built(world.runs[0]!);
    const call = decodeFunctionData({ abi: erc20Abi, data: tx!.data });
    expect([tx!.to, call.functionName, ...call.args!]).toEqual([USDC, 'approve', hyperEvmVenue()!.positionManager, pairedAmount(POOL, WIDE, 0, E18)!.amount1]);
    expect(world.runs[0]).toHaveLength(1);
    expect(await screen.findByTestId('hyperevm-add-send')).toBeEnabled();
  });

  it('an allowance that was not read is left to the send, which reads it again', async () => {
    world.allowance = 'fails';
    show();
    fireEvent.change(box(0), { target: { value: '1' } });
    expect(await screen.findByTestId('hyperevm-add-send')).toBeEnabled();
    expect(screen.queryByTestId('hyperevm-add-approve')).toBeNull();
  });

  it('refuses more than the wallet holds, and says which coin; a balance that was not read is a dash, never 0', () => {
    show();
    fireEvent.change(box(0), { target: { value: '5' } });
    expect(screen.getByTestId('hyperevm-add-off')).toHaveTextContent('Not enough HYPE');
    expect(screen.getByTestId('hyperevm-add-off')).toBeDisabled();
    cleanup();
    world.balances.USDC = 10n ** 12n; // only the HYPE is short, then only the USDC
    show();
    fireEvent.change(box(0), { target: { value: '5' } });
    expect(screen.getByTestId('hyperevm-add-off')).toHaveTextContent('Not enough HYPE');
    cleanup();
    world.balances.USDC = 1_000_000n;
    show();
    fireEvent.change(box(0), { target: { value: '1' } });
    expect(screen.getByTestId('hyperevm-add-off')).toHaveTextContent('Not enough USDC');
    cleanup();
    world.balances = {};
    show();
    expect(screen.getAllByText('You have –')).toHaveLength(2);
  });

  it('past an edge of the range it takes one coin: the other box is off and the line says so', () => {
    show();
    fireEvent.click(screen.getByLabelText('Custom'));
    expect(screen.getByTestId('hyperevm-add-off')).toHaveTextContent('Set a low and a high price');
    fireEvent.change(screen.getByLabelText('Low price, USDC per WHYPE'), { target: { value: '60' } });
    fireEvent.change(screen.getByLabelText('High price, USDC per WHYPE'), { target: { value: '90' } });
    expect(box(1)).toBeDisabled();
    expectTold(screen.getByTestId('hyperevm-add'), 'Out of your range now: takes only HYPE', /earns nothing until the price comes back/);
    fireEvent.change(box(0), { target: { value: '1' } });
    expect(screen.getByTestId('hyperevm-add-lines')).toHaveTextContent('HYPE in, at most0.999999');
    expect(screen.getByTestId('hyperevm-add-lines')).not.toHaveTextContent('USDC');
  });

  it('how a provider earns, what the venue keeps and how money can be lost are in view', () => {
    show();
    const form = screen.getByTestId('hyperevm-add');
    expect(figure(form, 'Providers earn')).toBe('0.25% of each trade');
    expect(figure(form, 'Venue keeps')).toBe('0.05% of each trade');
    expect(figure(form, 'Price slip')).toBe('0.5%');
    const cost = 'Price moves can cost you, and stop your fees';
    for (const why of [/holds one coin only/, /you can end with less than holding both/, /Only add what you can afford to lose/]) expectTold(form, cost, why);
    expectTold(form, 'No lock: your position is an NFT in your wallet', hyperEvmVenue()!.positionManager);
  });

  it('with no wallet the tank still pours, and the one press is to connect', () => {
    world.connected = false;
    show();
    fireEvent.change(screen.getByLabelText('HYPE level'), { target: { value: '100' } });
    expect(box(0).value).toBe('1');
    expect(box(1).value).not.toBe('');
    expect(screen.queryByTestId('hyperevm-add-send')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Connect Ethereum wallet' }).length).toBeGreaterThan(0);
  });
});

describe('a position', () => {
  beforeEach(() => {
    world.positions = [{ id: 7n, ...WIDE, liquidity: 10n ** 13n }];
  });
  const held = () => ({ tokenId: 7n, pool: POOL, ...WIDE, liquidity: 10n ** 13n, amount0: 0n, amount1: 0n, owed0: 5_000_000_000_000_000n, owed1: 200_000n, inRange: true });

  it('says what it holds and has earned; Collect is taps, and sends the one collect', async () => {
    show();
    const row = await screen.findByTestId('lp-position');
    expect(row).toHaveTextContent('In range: earning');
    expect(figure(row, 'WHYPE fees')).toBe('0.005');
    expect(figure(row, 'USDC fees')).toBe('0.2');
    fireEvent.click(within(row).getByRole('button', { name: 'Collect fees' }));
    expect(within(row).getByTestId('hyperevm-collect')).toHaveTextContent('0.005 HYPE + 0.2 USDC');
    fireEvent.click(within(row).getByRole('button', { name: 'Collect' }));
    await waitFor(() => expect(world.runs).toHaveLength(1));
    expect(await built(world.runs[0]!)).toEqual([collectTx({ venue: hyperEvmVenue()!, position: held(), recipient: OWNER, hype: true })]);
  });

  it('Take out opens the form on it: a tap sends nothing, a hold sends the one removal, of the part picked', async () => {
    show();
    fireEvent.click(within(await screen.findByTestId('lp-position')).getByRole('button', { name: 'Take out of #7' }));
    const form = screen.getByTestId('hyperevm-out');
    expect(within(form).getByRole('button', { name: 'Pick how much' })).toBeDisabled();
    fireEvent.click(within(form).getByRole('button', { name: '50%' }));
    const button = within(form).getByTestId('hyperevm-out-send');
    await tapPress(button);
    expect(world.runs).toHaveLength(0);
    await holdPress(button);
    await waitFor(() => expect(world.runs).toHaveLength(1));
    expect(world.runs[0]!.map((s) => s.label)).toEqual(['Take out 50%']);
    expect(await built(world.runs[0]!)).toEqual([removeTx({ venue: hyperEvmVenue()!, position: held(), pct: 50, recipient: OWNER, slippageBps: 50, deadline: 1_780_001_200n, hype: true })]);
    expect(await screen.findByTestId('hyperevm-out-landed')).toHaveTextContent('Out, and in your wallet.');
  });

  it('Add more keeps its range, and adds to that position', async () => {
    show();
    fireEvent.click(within(await screen.findByTestId('lp-position')).getByRole('button', { name: 'Add more to #7' }));
    expect(screen.queryByRole('radiogroup', { name: 'Your range' })).toBeNull();
    fireEvent.change(box(0), { target: { value: '1' } });
    await holdPress(await screen.findByTestId('hyperevm-add-send'));
    await waitFor(() => expect(world.runs).toHaveLength(1));
    expect(world.runs[0]!.at(-1)!.label).toBe('Add to the position');
    const { data } = addTx({ venue: hyperEvmVenue()!, pool: POOL, ...WIDE, ...pairedAmount(POOL, WIDE, 0, E18)!, recipient: OWNER, slippageBps: 50, deadline: 1_780_001_200n, tokenId: 7n, useHype: true });
    expect((await world.runs[0]!.at(-1)!.tx())!.data).toBe(data);
  });
});
