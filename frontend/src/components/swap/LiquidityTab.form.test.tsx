/**
 * THE AMOUNTS THE FORM SHOWS ARE THE AMOUNTS IT SENDS, AND IT SENDS THEM ONLY WHEN HELD.
 *
 * The tank (components/pour) only fills the two boxes. What reaches the wallet is read back off the
 * boxes: an approval for exactly what was typed, then one addLiquidityETH with exactly those two
 * amounts, sent by one held second (owner, 2026-12-15: the pools as Solana's, "fun to use"). A tap
 * sends nothing, a landed add empties the boxes (a full form is one hold away from the same add
 * again), and a refused one leaves them as they were.
 *
 * Driven through the real form and the real hook; only wagmi is stubbed, and it answers by query.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { formatUnits, parseUnits } from 'viem';

type Hex = `0x${string}`;
type Sent = { address: Hex; functionName: string; args: readonly unknown[]; value?: bigint; chainId: number };

const ME = '0x1111111111111111111111111111111111111111';
const w = vi.hoisted(() => ({
  connected: true,
  /** Reads that do not answer: 'getPair', 'getReserves', 'token0'. */
  unread: [] as string[],
  /** getPair, by factory in lowercase; a factory not here has no pair. */
  pairs: {} as Record<string, string>,
  /** In the pair's own order: token0 is the ETH side. */
  reserves: [0n, 0n] as [bigint, bigint],
  eth: 0n,
  token: 0n,
  lp: 0n,
  supply: 0n,
  allowance: 0n,
  weth: '',
  hash: undefined as string | undefined,
  receipt: undefined as { status: 'success'; to: string; transactionHash: string } | undefined,
  error: null as Error | null,
  writeContract: vi.fn(),
}));
const PAIR = '0x5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a';

vi.mock('wagmi', () => {
  const answer = (c: { address: string; functionName: string }) => {
    const onPair = c.address.toLowerCase() === '0x5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a';
    const is = (result: unknown) => ({ status: 'success' as const, result });
    if (w.unread.includes(c.functionName)) return { status: 'failure' as const };
    switch (c.functionName) {
      case 'getReserves': return onPair ? is([...w.reserves, 0]) : { status: 'failure' as const };
      case 'token0': return onPair ? is(w.weth) : { status: 'failure' as const };
      case 'totalSupply': return is(w.supply);
      case 'balanceOf': return is(onPair ? w.lp : w.token);
      case 'allowance': return is(w.allowance);
      case 'kLast': return is(1n);
      default: throw new Error(`unstubbed read: ${c.functionName}`);
    }
  };
  return {
    useAccount: () => (w.connected ? { address: '0x1111111111111111111111111111111111111111', isConnected: true } : { address: undefined, isConnected: false }),
    useChainId: () => 1,
    useWalletClient: () => ({ data: undefined }),
    useBalance: ({ query }: { query: { enabled: boolean } }) => ({ data: query.enabled ? { value: w.eth, decimals: 18 } : undefined, isError: false }),
    useReadContract: ({ address, functionName }: { address: string; functionName: string }) => ({
      data: w.unread.includes(functionName) ? undefined : functionName === 'POOL_OPENING_FEE' ? 6n * 10n ** 15n : functionName === 'getPair' ? (w.pairs[address.toLowerCase()] ?? '0x0000000000000000000000000000000000000000') : undefined,
      isError: w.unread.includes(functionName),
      refetch: vi.fn(),
    }),
    useReadContracts: ({ contracts, query }: { contracts: readonly { address: string; functionName: string }[]; query?: { enabled?: boolean } }) => ({
      data: query?.enabled === false ? undefined : contracts.map(answer),
      refetch: vi.fn(),
      isLoading: false,
    }),
    useWriteContract: () => ({ writeContract: w.writeContract, data: w.hash, isPending: false, reset: vi.fn(), error: w.error }),
    useWaitForTransactionReceipt: () => ({ data: w.receipt, isLoading: false, isSuccess: !!w.receipt, isError: false }),
  };
});
vi.mock('@rainbow-me/rainbowkit', () => ({
  ConnectButton: { Custom: ({ children }: { children: (p: { openConnectModal: () => void; mounted: boolean }) => React.ReactNode }) => children({ openConnectModal: () => {}, mounted: true }) },
}));
vi.mock('../ArtImg', () => ({ ArtImg: () => null }));
vi.mock('./TokenSelectModal', () => ({ TokenSelectModal: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

import { LiquidityTab } from './LiquidityTab';
import { holdPress, tapPress } from '../../test/holdPress';
import { liquidityVenueOn } from '../../lib/chains/liquidityVenue';
import { TOWELI_ADDRESS } from '../../lib/constants';

const E18 = 10n ** 18n;
const HASH = `0x${'ab'.repeat(32)}`;
const venue = (chainId: number) => liquidityVenueOn(chainId)!;

const form = (chainId: number) => <MemoryRouter><LiquidityTab chainId={chainId} /></MemoryRouter>;
let view: ReturnType<typeof render>;
let chain = 1;
const show = (chainId = 1) => {
  chain = chainId;
  w.weth = venue(chainId).weth;
  view = render(form(chainId));
};
const again = () => view.rerender(form(chain));

const box = (coin: string) => screen.getByRole('textbox', { name: `${coin} to put in` }) as HTMLInputElement;
const type = (coin: string, value: string) => fireEvent.change(box(coin), { target: { value } });
const boxes = (a = 'ETH', b = 'TOWELI') => [box(a).value, box(b).value];
/** The tank, by the same control a keyboard has: 0 to 100 of what the wallet can put in. */
const pour = (coin: string, level: number) => fireEvent.change(screen.getByRole('slider', { name: `${coin} level` }), { target: { value: String(level) } });
const last = () => screen.getByTestId('liquidity-submit');
const sent = () => w.writeContract.mock.calls.map(([c]) => c as Sent);
/** A receipt for what was just sent, addressed to the contract it was sent to. */
function land(hash = HASH) {
  w.hash = hash;
  w.receipt = { status: 'success', to: sent().at(-1)!.address.toLowerCase(), transactionHash: hash };
  again();
}

beforeEach(() => {
  w.connected = true;
  w.unread = [];
  w.pairs = { [venue(1).factory.toLowerCase()]: PAIR, [venue(8453).factory.toLowerCase()]: PAIR };
  // 1 ETH = 50,000 of the other coin.
  w.reserves = [2n * E18, 100_000n * E18];
  w.eth = E18;
  w.token = 1_000_000n * E18;
  w.lp = 0n;
  w.supply = 400n * E18;
  w.allowance = 2n ** 256n - 1n;
  w.hash = undefined;
  w.receipt = undefined;
  w.error = null;
  w.writeContract.mockReset();
});

describe('the boxes', () => {
  it("a pour fills both at the pool's own ratio, whichever coin is poured", () => {
    show();
    pour('ETH', 50);
    expect(boxes()).toEqual(['0.498', '24900']);
    pour('TOWELI', 20);
    expect(boxes()).toEqual(['0.1994', '9970']);
  });

  it('a comma typed for a decimal point is one; a pasted "68,066" is refused, never read as 68.066', () => {
    show();
    type('ETH', '0,5');
    expect(boxes()).toEqual(['0.5', '25000']);
    expect(last()).toBeEnabled();
    type('TOWELI', '68,066');
    expect(box('TOWELI')).toHaveValue('68,066');
    expect(box('TOWELI')).toHaveAccessibleDescription(/Digits only, up to 18 decimals/);
    // The other box does not keep an amount that answers a number nobody typed.
    expect(box('ETH')).toHaveValue('');
    expect(last()).toBeDisabled();
    expect(last()).toHaveTextContent('Enter both amounts');
  });

  it('more decimals than the coin has is refused, not cut', () => {
    w.reserves = [100n * E18, 250_000n * 10n ** 6n];
    show(8453);
    type('USDC', '1.123456');
    expect(box('USDC')).not.toHaveAccessibleDescription(/Digits only/);
    expect(last()).toBeEnabled();
    type('USDC', '1.1234567');
    expect(box('USDC')).toHaveAccessibleDescription(/Digits only, up to 6 decimals/);
    expect(last()).toBeDisabled();
  });
});

describe('what Max and a full pour leave for the network fee', () => {
  it('an add keeps it back from the ETH, not from the other coin', () => {
    w.token = 100_000n * E18;
    show();
    pour('ETH', 100);
    expect(boxes()).toEqual(['0.997', '49850']);
    expect(last()).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Max TOWELI' }));
    expect(box('TOWELI')).toHaveValue('100000');
    fireEvent.click(screen.getByRole('button', { name: 'Max ETH' }));
    expect(boxes()).toEqual(['0.997', '49850']);
  });

  it('opening a pool keeps the opening fee back as well, and is sent with it on top', async () => {
    w.pairs = {};
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Max ETH' }));
    // 1 ETH, less 0.008 for the network and 0.006 to open.
    expect(box('ETH')).toHaveValue('0.986');
    pour('ETH', 100);
    expect(box('ETH')).toHaveValue('0.986');
    type('TOWELI', '1000');
    expect(last()).toHaveTextContent('Hold to open the pool');
    await holdPress(last());
    expect(sent()).toHaveLength(1);
    expect(sent()[0]!.value).toBe(parseUnits('0.986', 18) + parseUnits('0.006', 18));
  });

  it('a balance the network fee eats whole has no Max and says why', () => {
    w.eth = parseUnits('0.002', 18);
    show();
    expect(screen.queryByRole('button', { name: 'Max ETH' })).toBeNull();
    expect(box('ETH')).toHaveAccessibleDescription(/You have 0\.002: the network fee needs it/);
  });
});

describe('what is sent', () => {
  it('an approval asks for exactly the amount typed, and landing it clears nothing', () => {
    w.allowance = 0n;
    show();
    type('ETH', '0.5');
    expect(last()).toHaveTextContent('Approve TOWELI');
    expect(screen.getByTestId('liquidity-step')).toHaveTextContent('Allows exactly 25000 TOWELI; nothing moves yet.');
    fireEvent.click(last());
    expect(sent().map((c) => [c.functionName, c.address, c.args])).toEqual([
      ['approve', TOWELI_ADDRESS, [expect.stringMatching(/^0x/), 25_000n * E18]],
    ]);
    land();
    expect(boxes()).toEqual(['0.5', '25000']);
    expect(screen.queryByTestId('liquidity-landed')).toBeNull();
    w.allowance = 25_000n * E18;
    again();
    expect(last()).toHaveTextContent('Hold to add liquidity');
  });

  it('a tap sends nothing', async () => {
    show();
    type('ETH', '0.5');
    await tapPress(last());
    expect(w.writeContract).not.toHaveBeenCalled();
    expect(boxes()).toEqual(['0.5', '25000']);
  });

  it('one held second sends once, with exactly the amounts in the boxes', async () => {
    show();
    type('ETH', '0.123');
    await holdPress(last());
    expect(sent()).toHaveLength(1);
    const { functionName, address, args, value, chainId } = sent()[0]!;
    expect([functionName, address, chainId]).toEqual(['addLiquidityETH', venue(1).router, 1]);
    expect(boxes()).toEqual(['0.123', formatUnits(args[1] as bigint, 18)]);
    expect([args[0], args[1], value]).toEqual([TOWELI_ADDRESS, 6_150n * E18, parseUnits('0.123', 18)]);
    // The floor is half a percent under each, the price slip in view, and the shares come to this wallet.
    expect([args[2], args[3], args[4]]).toEqual([(6_150n * E18 * 9_950n) / 10_000n, (parseUnits('0.123', 18) * 9_950n) / 10_000n, ME]);
  });

  it('an add that landed empties the boxes and says Confirmed; the next one starts clean', async () => {
    show();
    type('ETH', '0.5');
    await holdPress(last());
    land();
    expect(screen.getByTestId('liquidity-landed')).toHaveTextContent('You’re in. Confirmed! View on Explorer');
    expect(screen.queryByTestId('liquidity-submit')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add more' }));
    expect(boxes()).toEqual(['', '']);
    expect(last()).toBeDisabled();
    expect(sent()).toHaveLength(1);
  });

  it('one refused in the wallet keeps the boxes, and says nothing landed', async () => {
    show();
    type('ETH', '0.5');
    await holdPress(last());
    w.error = Object.assign(new Error('User rejected the request.'), { name: 'UserRejectedRequestError' });
    again();
    expect(boxes()).toEqual(['0.5', '25000']);
    expect(screen.queryByTestId('liquidity-landed')).toBeNull();
    expect(last()).toHaveTextContent('Hold to add liquidity');
    expect(last()).toBeEnabled();
  });

  it('"All" takes out exactly the shares held, to the last unit', async () => {
    w.lp = 123_456_789_012_345_678_901n;
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Remove liquidity' }));
    expect(last()).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    await holdPress(last());
    expect(sent()).toHaveLength(1);
    expect([sent()[0]!.functionName, sent()[0]!.args[1]]).toEqual(['removeLiquidityETH', 123_456_789_012_345_678_901n]);
    // Never an open door on the price: both coins have a floor.
    expect(sent()[0]!.args[2]).toBe((((w.lp * w.reserves[1]) / w.supply) * 9_950n) / 10_000n);
    expect(sent()[0]!.args[3]).toBe((((w.lp * w.reserves[0]) / w.supply) * 9_950n) / 10_000n);
  });
});

describe('a pool that was not read is never acted on', () => {
  // The least a take-out may pay is worked out from the pool's amounts: unread, it would be sent as 0 of both coins.
  it('a take-out with the pool\'s amounts unread cannot be held, and shows no figure', async () => {
    w.lp = 10n * E18;
    w.supply = 100n * E18;
    w.allowance = 2n ** 255n;
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Remove liquidity' }));
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(last()).toHaveTextContent('Hold to take it out');
    w.unread = ['getReserves'];
    again();
    expect(last()).toBeDisabled();
    expect(last()).toHaveTextContent('Pool not read: reload');
    expect(screen.getByTestId('liquidity-back')).toBeEmptyDOMElement();
    expect(w.writeContract).not.toHaveBeenCalled();
  });

  it('a factory that did not answer is not "100% of a new pool": nothing can be held', () => {
    w.unread = ['getPair'];
    w.allowance = 2n ** 255n;
    show(8453);
    type('ETH', '0.1');
    expect(last()).toBeDisabled();
    expect(last()).toHaveTextContent('Pool not read: reload');
    expect(screen.getByTestId('liquidity-form')).toHaveTextContent('Your share– of the pool');
    expect(screen.getByTestId('liquidity-form')).not.toHaveTextContent('100%');
  });

  it('the first coin\'s address unread: the price is still the right way up', () => {
    // Base: WETH's address is the lower one, so the pair keeps it as token0. USDC has 6 decimals.
    w.reserves = [2n * E18, 8_000n * 10n ** 6n];
    w.unread = ['token0'];
    show(8453);
    type('ETH', '0.1');
    expect(boxes('ETH', 'USDC')).toEqual(['0.1', '400']);
  });

  it('an amount pasted with spaces round it is the amount', () => {
    show();
    type('ETH', ' 0.5 ');
    expect(boxes()).toEqual(['0.5', '25000']);
  });
});

it('with no wallet the boxes and the tank work on amounts to play with, and nothing can be sent', () => {
  w.connected = false;
  show();
  pour('ETH', 100);
  expect(boxes()).toEqual(['1', '50000']);
  type('ETH', '2');
  expect(boxes()).toEqual(['2', '100000']);
  expect(screen.queryByTestId('liquidity-submit')).toBeNull();
  expect(screen.getByRole('button', { name: 'Connect Ethereum wallet' })).toBeEnabled();
  // It says nothing of a wallet that is not there.
  expect(box('ETH')).not.toHaveAccessibleDescription(/You have/);
  act(() => void fireEvent.keyDown(box('TOWELI'), { key: 'Enter' }));
  expect(w.writeContract).not.toHaveBeenCalled();
});
