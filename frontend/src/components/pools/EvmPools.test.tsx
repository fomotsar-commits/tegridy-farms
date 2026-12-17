// The pool list on Ethereum, Base and Robinhood Chain says only what its reads returned: "No pools
// yet" only when every factory answered 0, "not read" for a factory or a pool that did not answer,
// and a dash for a reserve that did not land. A pool whose venue cut reads off (kLast 0) is listed
// since 2026-12-15 (owner: "other chains … their lps dont even show"), says so, and has no Add and
// no Swap, as one whose cut did not answer. Your positions never says "none" about a share nobody read.
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { BASE, BRB, BRB_PAIR, answer, fake, oneBrbPool, resetFake } from '../../test/fakeFactory';
import { expectTold, figure } from '../../test/tell';
import { liquidityVenueOn } from '../../lib/chains/liquidityVenue';
import { pairViewOf, pairWorthUsd } from '../../lib/evm/pairView';
import { resetField, useFieldPools, useFieldView } from '../../lib/solana/lp/fieldStore';
import { useVenuePairs, type VenuePairsRead } from '../../hooks/useVenuePairs';
import type { VenuePositionsRead } from '../../hooks/useVenuePositions';

vi.mock('wagmi', async () => {
  const f = await import('../../test/fakeFactory');
  return { useReadContract: f.useReadContract, useReadContracts: f.useReadContracts };
});
vi.mock('@rainbow-me/rainbowkit', () => ({
  ConnectButton: { Custom: ({ children }: { children: (p: { openConnectModal: () => void; mounted: boolean }) => React.ReactNode }) => children({ openConnectModal: () => {}, mounted: true }) },
}));

import { EvmPoolList, EvmPositions, sharePercent, type EvmPool } from './EvmPools';

const NAMES: Record<number, string> = { 1: 'Ethereum', 8453: 'Base', 4663: 'Robinhood Chain' };
const onPick = vi.fn();

/** The pools as the page names them, from the same read it makes. */
function usePools(chainId: number, ethUsd: number) {
  const read = useVenuePairs(chainId);
  const pools: EvmPool[] = read.status === 'listed'
    ? read.pairs.map((p) => {
        const view = pairViewOf(chainId, liquidityVenueOn(chainId)!.weth, p);
        return { ...view, worth: pairWorthUsd(view, ethUsd) };
      })
    : [];
  return { read, pools };
}
function List({ chainId, ethUsd }: { chainId: number; ethUsd: number }) {
  const { read, pools } = usePools(chainId, ethUsd);
  return <EvmPoolList chainId={chainId} name={NAMES[chainId]!} read={read} pools={pools} onPick={onPick} />;
}
const show = (chainId = 8453, ethUsd = 0) => render(<MemoryRouter><List chainId={chainId} ethUsd={ethUsd} /></MemoryRouter>);
const card = () => screen.getByTestId('lp-all-pools');
const rows = () => screen.queryAllByTestId('lp-all-pools-row');
const rowOf = (name: RegExp) => {
  const found = rows().filter((r) => name.test(r.textContent ?? ''));
  expect(found, `one row ${name}`).toHaveLength(1);
  return found[0]!;
};
/** Nothing on the row starts a trade or a deposit. */
const offersNothing = (row: HTMLElement) => {
  expect(within(row).queryByRole('button', { name: /^Add/ })).toBeNull();
  expect(within(row).queryByRole('link', { name: /^Swap/ })).toBeNull();
};
/** A second pool on Base's old factory. */
function anotherPool(address: string, over: { token0?: string; kLast?: bigint } = {}) {
  fake.length = { data: 2n, isError: false };
  answer(BASE.factory, 'allPairs', address, [1n]);
  answer(address, 'token0', over.token0 ?? BRB);
  answer(address, 'token1', BASE.weth);
  answer(address, 'getReserves', [1_000n * 10n ** 18n, 10n ** 18n, 0]);
  answer(address, 'kLast', over.kLast ?? 1n);
}

beforeEach(() => {
  resetFake();
  resetField();
  onPick.mockReset();
});

describe('the pool list', () => {
  it('says "No pools yet" when the factories answered 0', () => {
    fake.length = { data: 0n, isError: false };
    show();
    expect(screen.getByTestId('lp-all-pools-none')).toHaveTextContent('No pools yet. Open the first one.');
  });

  it('says it could not read, never "no pools", when a factory did not answer', () => {
    fake.length = { data: undefined, isError: true };
    show();
    expectTold(screen.getByRole('alert'), 'Base pools not read. Reload to try again', 'That does not mean there are no pools.');
    expect(card()).not.toHaveTextContent('No pools yet');
    expect(rows()).toEqual([]);
  });

  it('says it is reading while the count is on its way', () => {
    show(4663);
    expect(screen.getByRole('status')).toHaveTextContent('Reading Robinhood Chain pools');
    expect(card()).not.toHaveTextContent('No pools yet');
  });

  it('names a pool it could not read, with nothing to press', () => {
    oneBrbPool();
    fake.length = { data: 2n, isError: false };
    show();
    expect(rowOf(/BRB \/ ETH/)).toBeInTheDocument();
    const lost = rowOf(/^Pool 2/);
    expect(lost).toHaveTextContent('Could not be read just now');
    expect(within(lost).queryAllByRole('button')).toEqual([]);
    expect(within(lost).queryAllByRole('link')).toEqual([]);
  });

  it('draws an unread reserve as a dash, with no price and no dollars', () => {
    oneBrbPool();
    fake.answers.delete(`${BRB_PAIR.toLowerCase()}:getReserves:`);
    show(8453, 4_000);
    const row = rowOf(/BRB \/ ETH/);
    expect(row).toHaveTextContent('Holds – BRB and – ETH');
    expect(row).toHaveTextContent('Price not read');
    expect(row).not.toHaveTextContent(/\$/);
    expect(within(row).getByRole('button', { name: 'Add to BRB / ETH' })).toBeEnabled();
  });

  it('a side that was read as 0 is a 0, and the pool has no price, not an unread one', () => {
    oneBrbPool();
    answer(BRB_PAIR, 'getReserves', [0n, 0n, 0]);
    show();
    expect(rowOf(/BRB \/ ETH/)).toHaveTextContent('Holds 0 BRB and 0 ETHNo price: one side is empty');
  });

  it('a pool with its cut on opens the form from Add, and its coin is swapped only where the swap lists it', () => {
    oneBrbPool();
    anotherPool('0x00000000000000000000000000000000000000c2', { token0: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' });
    answer('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 'symbol', 'USDC');
    answer('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 'decimals', 6);
    show();
    fireEvent.click(within(rowOf(/BRB \/ ETH/)).getByRole('button', { name: 'Add to BRB / ETH' }));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick.mock.calls[0]![0]).toMatchObject({ chainId: 8453, a: { symbol: 'ETH' }, b: { symbol: 'BRB', address: BRB }, mode: 'add' });
    expect(within(rowOf(/BRB \/ ETH/)).queryByRole('link', { name: 'Swap BRB / ETH' })).toBeNull();
    expect(within(rowOf(/USDC \/ ETH/)).getByRole('link', { name: 'Swap USDC / ETH' })).toHaveAttribute('href', '/swap?c=8453&buy=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913');
  });

  it('lists a pool whose venue cut reads off, says so, and offers no Add and no Swap on it', () => {
    oneBrbPool();
    const OFF = '0x000000000000000000000000000000000000c0ff';
    const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
    anotherPool(OFF, { token0: USDC, kLast: 0n });
    answer(USDC, 'symbol', 'USDC');
    answer(USDC, 'decimals', 6);
    show();
    const off = rowOf(/USDC \/ ETH/);
    expectTold(off, 'New: the venue has not switched it on', 'Its providers keep the whole 0.3% of each trade, and can take their money out at any time');
    offersNothing(off);
    expect(within(off).getByRole('link', { name: /^View/ })).toBeInTheDocument();
    expect(within(rowOf(/BRB \/ ETH/)).getByRole('button', { name: /^Add/ })).toBeInTheDocument();
  });

  it('APEMAN / ETH on Ethereum: no Swap while its venue cut is off, a Swap into APEMAN once it is on', () => {
    // The pool as read on chain 2026-12-16 (lib/tokenList.ts ETHEREUM_SWAP_TOKENS).
    const APEMAN = '0xabAb3B0DB38f2303ACbCAB672905E41A18e396d8';
    const weth = liquidityVenueOn(1)!.weth;
    const apemanPool = (kLast: bigint): EvmPool => ({
      ...pairViewOf(1, weth, {
        index: 0,
        factory: '0xf73C993A1303Fe3612c5F878783CEf63D080834E',
        address: '0xD45dB7ec5DC812AAADdf1a4fA41b3Ea9c28B24Af',
        token0: { address: APEMAN, symbol: 'APEMAN', decimals: 9 },
        token1: { address: weth, symbol: 'WETH', decimals: 18 },
        reserve0: 382_734_778_865_383_557n,
        reserve1: 201_942_552_795_136_242n,
        kLast,
      }),
      worth: null,
    });
    const listOf = (p: EvmPool) => (
      <MemoryRouter>
        <EvmPoolList chainId={1} name="Ethereum" read={{ status: 'listed', total: 1, pairs: [p.pair] }} pools={[p]} onPick={onPick} />
      </MemoryRouter>
    );
    const { rerender } = render(listOf(apemanPool(0n)));
    offersNothing(rowOf(/APEMAN \/ ETH/));

    rerender(listOf(apemanPool(1n)));
    const on = rowOf(/APEMAN \/ ETH/);
    expect(on).not.toHaveTextContent('has not switched it on');
    expect(within(on).getByRole('link', { name: 'Swap APEMAN / ETH' })).toHaveAttribute('href', `/swap?c=1&buy=${APEMAN}`);
    expect(within(on).getByText(APEMAN)).toBeVisible();
  });

  it('says the split is not read when kLast did not answer, and offers no Add and no Swap', () => {
    oneBrbPool();
    fake.answers.delete(`${BRB_PAIR.toLowerCase()}:kLast:`);
    show();
    const row = rowOf(/BRB \/ ETH/);
    expectTold(row, 'Fee split not read: no Add', 'Who earns what on this pool did not answer just now');
    expect(row).not.toHaveTextContent('has not switched it on');
    offersNothing(row);
  });

  it("a coin that copies a listed coin's ticker reads fake, with its whole address; look-alike letters are the address", () => {
    oneBrbPool();
    answer(BRB, 'symbol', 'USDC');
    const { unmount } = show();
    const row = rowOf(/^fake USDC \/ ETH/);
    expect(within(row).getByText(BRB)).toBeVisible();
    unmount();

    // The second letter is Cyrillic.
    answer(BRB, 'symbol', 'U\u0405DC');
    show();
    expect(rowOf(/^0x0e86\.\.\.e0d8 \/ ETH/)).not.toHaveTextContent('U\u0405DC');
  });

  it('a coin off the list always has its whole address on the row', () => {
    oneBrbPool();
    show();
    expect(within(rowOf(/BRB \/ ETH/)).getByText(BRB)).toBeVisible();
  });

  it('refuses a coin with more than 18 decimals, as the token picker does', () => {
    oneBrbPool();
    answer(BRB, 'decimals', 24);
    show();
    const row = rowOf(/BRB \/ ETH/);
    offersNothing(row);
    expectTold(row, 'Coin not supported here', 'One of its coins has more than 18 decimals, which this form refuses.');
  });

  it.each([[8453, 'https://basescan.org/address/'], [1, 'https://etherscan.io/address/']])('links the pool to its explorer on its own chain (%i)', (chainId, explorer) => {
    oneBrbPool();
    const venue = liquidityVenueOn(chainId)!;
    answer(venue.factory, 'allPairs', BRB_PAIR, [0n]);
    answer(BRB_PAIR, 'token1', venue.weth);
    show(chainId);
    expect(within(rowOf(/BRB \/ ETH/)).getByRole('link', { name: 'View BRB / ETH on the block explorer' })).toHaveAttribute('href', `${explorer}${BRB_PAIR}`);
  });

  it('says how many pools it left out when there are more than it lists', () => {
    oneBrbPool();
    fake.length = { data: 53n, isError: false };
    // One factory's worth: the opening one is asked the same number by the fake, so both are cut at 50.
    show();
    expect(card()).toHaveTextContent('6 more pools than this list holds');
  });
});

describe("the page's drawing follows the list", () => {
  const drawn = () => renderHook(() => ({ pools: useFieldPools(), view: useFieldView() })).result.current;

  it('a press on a tank does what its row does: it opens an Add, and nothing where the row has none', () => {
    oneBrbPool();
    const { unmount } = show(8453, 4_000);
    expect(drawn().pools).toEqual([{ address: BRB_PAIR, tokenMint: BRB_PAIR, name: 'BRB/ETH', usd: 400, stocked: true }]);
    const press = drawn().view!;
    act(() => press(BRB_PAIR));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick.mock.calls[0]![0]).toMatchObject({ chainId: 8453, b: { address: BRB }, mode: 'add' });
    unmount();

    onPick.mockReset();
    answer(BRB_PAIR, 'kLast', 0n);
    show();
    const noAdd = drawn().view!;
    act(() => noAdd(BRB_PAIR));
    expect(onPick).not.toHaveBeenCalled();
  });
});

describe('your positions', () => {
  const held = (over: Partial<VenuePositionsRead> = {}): VenuePositionsRead => ({ status: 'read', held: [], unread: 0, refetch: () => {}, ...over });
  function Mine({ positions, connected = true, staked = null, stakedUnread, ethUsd = 4_000, list }: { positions: VenuePositionsRead; connected?: boolean; staked?: string | null; stakedUnread?: boolean; ethUsd?: number; list?: VenuePairsRead }) {
    const { pools, read } = usePools(8453, ethUsd);
    return <EvmPositions chainId={8453} name="Base" pools={pools} read={list ?? read} positions={positions} connected={connected} staked={staked} stakedUnread={stakedUnread} onPick={onPick} />;
  }
  const mine = (props: Parameters<typeof Mine>[0]) => render(<MemoryRouter><Mine {...props} /></MemoryRouter>);
  const BRB_SHARE = { pair: BRB_PAIR, lp: 25n, supply: 200n } as const;

  it('shows the share of a pool held, what it is worth, and both coins', () => {
    oneBrbPool();
    mine({ positions: held({ held: [BRB_SHARE] }) });
    const row = screen.getByTestId('lp-position');
    // An eighth of 100,000 BRB and 0.05 ETH, at $4,000.
    expect(figure(row, 'Your share')).toBe('12.5%');
    expect(figure(row, 'Worth about')).toBe('$50.00');
    expect(figure(row, 'BRB')).toBe('12,500');
    expect(figure(row, 'ETH')).toBe('0.00625');
    fireEvent.click(within(row).getByRole('button', { name: 'Add more to BRB / ETH' }));
    fireEvent.click(within(row).getByRole('button', { name: 'Take out of BRB / ETH' }));
    expect(onPick.mock.calls.map(([p]) => [p.chainId, p.b.address, p.mode])).toEqual([[8453, BRB, 'add'], [8453, BRB, 'remove']]);
  });

  it('what the pool holds not read: the share is still shown, and its worth is "not read", never $0', () => {
    oneBrbPool();
    fake.answers.delete(`${BRB_PAIR.toLowerCase()}:getReserves:`);
    mine({ positions: held({ held: [BRB_SHARE] }) });
    const row = screen.getByTestId('lp-position');
    expect([figure(row, 'Your share'), figure(row, 'Worth about'), figure(row, 'BRB'), figure(row, 'ETH')]).toEqual(['12.5%', 'not read', 'not read', 'not read']);
  });

  it.each([['off', 0n], ['unread', null]])('a pool whose cut is %s can be taken out of, and not added to', (_cut, kLast) => {
    oneBrbPool();
    if (kLast === null) fake.answers.delete(`${BRB_PAIR.toLowerCase()}:kLast:`);
    else answer(BRB_PAIR, 'kLast', kLast);
    mine({ positions: held({ held: [BRB_SHARE] }) });
    const row = screen.getByTestId('lp-position');
    expect(within(row).getByRole('button', { name: 'Take out of BRB / ETH' })).toBeEnabled();
    expect(within(row).queryByRole('button', { name: /^Add more/ })).toBeNull();
  });

  it('says none only when every share was read; one that did not answer is said', () => {
    oneBrbPool();
    // One pool, and its address was read: the whole list was asked.
    const whole: VenuePairsRead = { status: 'listed', total: 1, pairs: [{ index: 0, factory: BASE.factory, address: BRB_PAIR, token0: null, token1: null, reserve0: null, reserve1: null, kLast: null }] };
    for (const list of [whole, { status: 'empty' } as const]) {
      const { unmount } = mine({ positions: held(), list });
      expect(screen.getByTestId('lp-positions-none')).toHaveTextContent('None on Base yet.');
      unmount();
    }
    mine({ positions: held({ unread: 1 }), list: whole });
    expect(screen.queryByTestId('lp-positions-none')).toBeNull();
    expectTold(screen.getByTestId('lp-positions'), '1 pool not read: a share may be missing here', 'It is still in your wallet.');
  });

  // The wallet is asked only about the pools the list holds: until that list is read whole, nothing found is not "none".
  it('never says none of a list that is still loading, did not answer, or holds fewer pools than there are', () => {
    oneBrbPool();
    const none = () => screen.queryByTestId('lp-positions-none');
    const loading = mine({ positions: held({ status: 'off' }), list: { status: 'loading' } });
    expect(none()).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Reading your positions…');
    loading.unmount();
    const unread = mine({ positions: held({ status: 'off' }), list: { status: 'unread' } });
    expect(none()).toBeNull();
    expectTold(screen.getByTestId('lp-positions'), 'Base pools not read', 'They are still in your wallet.');
    unread.unmount();
    mine({ positions: held(), list: { status: 'listed', total: 3, pairs: [] } });
    expect(none()).toBeNull();
    expectTold(screen.getByTestId('lp-positions'), '3 pools not read: a share may be missing here', 'It is still in your wallet.');
  });

  it('never says none while the farm did not answer how many shares are staked', () => {
    oneBrbPool();
    mine({ positions: held(), stakedUnread: true, list: { status: 'empty' } });
    expect(screen.queryByTestId('lp-positions-none')).toBeNull();
    expectTold(screen.getByTestId('lp-positions'), 'Shares staked in the farm not read', 'are still in the farm');
  });

  it('shares staked in the farm are said, and are not "none"', () => {
    oneBrbPool();
    mine({ positions: held(), staked: '12.0000' });
    expect(screen.queryByTestId('lp-positions-none')).toBeNull();
    expectTold(screen.getByTestId('lp-positions'), '12.0000 TOWELI / ETH shares staked in the farm', 'Staked shares are in the farm, not in your wallet.');
    expect(screen.getByText('Open the farm')).toHaveAttribute('href', '/farm');
  });

  it('with no wallet asks for one, and says nothing about what it holds', () => {
    oneBrbPool();
    mine({ positions: held({ status: 'off' }), connected: false });
    expect(screen.getByRole('button', { name: 'Connect Ethereum wallet' })).toBeEnabled();
    expect(screen.queryByTestId('lp-positions-none')).toBeNull();
  });

  it('a share is cut down, never written as more than it is', () => {
    expect([sharePercent(0n, 100n), sharePercent(1n, 1_000_000n), sharePercent(12_999n, 100_000n), sharePercent(5n, 0n), sharePercent(7n, 7n)]).toEqual(['0%', '<0.01%', '12.99%', '0%', '100%']);
  });
});
