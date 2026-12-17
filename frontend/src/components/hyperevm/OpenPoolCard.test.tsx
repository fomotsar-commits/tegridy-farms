import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { decodeFunctionData } from 'viem';
import { WHYPE, hyperEvmVenueFrom } from '../../lib/chains/hyperEvm';
import { POOL_OPENER_ABI } from '../../lib/hyperevm/opener';
import type { ReadCall } from '../../lib/hyperevm/pools';
import { holdPress, tapPress } from '../../test/holdPress';
import { expectTold, figure } from '../../test/tell';

/**
 * The open form, walked against a pretend chain and wallet (the addresses are not contracts):
 * a coin off the list shows its own ticker, whole address and a warning; a wallet without
 * big blocks has nothing to hold; with them, the form names the fee and the treasury, and the
 * one transaction, sent by a whole second's hold, pays exactly the opener's fee with the coins sorted.
 */
const OPENER = '0x1000000000000000000000000000000000000007' as const;
const PEPE = '0xfffffffffffffffffffffffffffffffffffff001';
const POOL = '0x3000000000000000000000000000000000000003';
const FEE = 230_000_000_000_000_000n;
const TREASURY = '0x1000000000000000000000000000000000000006';
const chainState = { bigBlocks: true as boolean, poolOpen: false, treasury: TREASURY as string, coinThrows: false };
const sent: { label: string; tx: () => Promise<unknown> }[][] = [];

vi.mock('./useHyperEvm', () => ({
  asReader: (c: unknown) => c,
  useHyperEvmClient: () => client,
  useBalance: () => 10n ** 18n,
}));
const client = {
  request: async ({ method }: { method: string }) => (method === 'eth_usingBigBlocks' ? chainState.bigBlocks : null),
  multicall: async ({ contracts }: { contracts: ReadCall[] }) => {
    if (chainState.coinThrows && contracts.some((c) => c.address.toLowerCase() === PEPE)) throw new Error('rate limited');
    return answers(contracts);
  },
};
const answers = (contracts: ReadCall[]) => contracts.map((c) => {
    const ok = (result: unknown) => ({ status: 'success' as const, result });
    if (c.address.toLowerCase() === PEPE) return ok(c.functionName === 'decimals' ? 18 : c.functionName === 'symbol' ? 'PEPE' : 'Pepe');
    if (c.functionName === 'POOL_OPENING_FEE') return ok(FEE);
    if (c.functionName === 'TREASURY') return ok(chainState.treasury);
    if (c.functionName === 'getPool') return ok(chainState.poolOpen ? POOL : '0x0000000000000000000000000000000000000000');
    if (c.functionName === 'slot0') return ok([1n << 96n, 0, 0, 0, 0, 0x66, true]);
    if (c.functionName === 'liquidity' || c.functionName === 'balanceOf') return ok(0n);
    return { status: 'failure' as const };
  });

import { OpenPoolCard } from './OpenPoolCard';

const VENUE = hyperEvmVenueFrom({
  factory: '0x1000000000000000000000000000000000000001', positionManager: '0x1000000000000000000000000000000000000002',
  quoterV2: '0x1000000000000000000000000000000000000003', universalRouter: '0x1000000000000000000000000000000000000004',
  feeAdapter: '0x1000000000000000000000000000000000000005', treasury: '0x1000000000000000000000000000000000000006',
  siteFeeBps: 50, poolOpener: OPENER,
})!;
const send = {
  state: { kind: 'idle' as const }, reset: () => {}, onChain: true, isConnected: true, switchToHyperEvm: async () => {},
  address: '0x7000000000000000000000000000000000000007' as const,
  run: async (steps: { label: string; tx: () => Promise<unknown> }[]) => {
    sent.push(steps);
    return true;
  },
};

const form = () => screen.getByTestId('hyperevm-open');
/** Nothing can be sent: no hold on the form, and its button is off, saying why. */
const off = () => {
  expect(screen.queryByTestId('hyperevm-open-send')).toBeNull();
  const button = screen.getByTestId('hyperevm-open-off');
  expect(button).toBeDisabled();
  return button.textContent;
};

function renderCard(onAdd = vi.fn(), pools: unknown[] = []) {
  render(<OpenPoolCard venue={VENUE} opener={OPENER} pools={pools as never} send={send as never} onAdd={onAdd} onDone={() => {}} />);
  fireEvent.change(screen.getByTestId('hyperevm-open-coin'), { target: { value: PEPE } });
}

describe('the open-a-pool form', () => {
  beforeEach(() => {
    chainState.bigBlocks = true;
    chainState.poolOpen = false;
    chainState.treasury = TREASURY;
    chainState.coinThrows = false;
    sent.length = 0;
  });

  it('shows a coin off the list by its own ticker and whole address, with a warning', async () => {
    renderCard();
    expect(await screen.findByText('Not on the site\'s list: the ticker is its own claim. Check the address.')).toBeTruthy();
    expect(screen.getByText(PEPE)).toBeTruthy();
    expect(screen.getAllByText('PEPE').length).toBeGreaterThan(0);
  });

  it('a wallet without the big-block setting has nothing to hold, and is told why', async () => {
    chainState.bigBlocks = false;
    renderCard();
    fireEvent.change(await screen.findByTestId('hyperevm-open-price'), { target: { value: '0.001' } });
    await screen.findByTestId('hyperevm-open-block');
    expectTold(form(), 'Turn on big blocks first', /Your wallet needs Hyperliquid’s big-block setting on to open a pool\./);
    expect(off()).toBe('Turn on big blocks first');
  });

  it('with it, says the fee and the treasury; a tap sends nothing; a hold sends one transaction paying exactly the fee', async () => {
    renderCard();
    fireEvent.change(await screen.findByTestId('hyperevm-open-price'), { target: { value: '0.001' } });
    const button = await screen.findByTestId('hyperevm-open-send');
    const lines = within(screen.getByTestId('hyperevm-open-lines'));
    expect(lines.getByText('0.23 HYPE, to the treasury Safe')).toBeVisible();
    expect(lines.getByText('1 PEPE = 0.001 HYPE')).toBeVisible();
    expect(figure(form(), 'To open')).toBe('0.23 HYPE to the venue');
    expect(screen.getByText(VENUE.treasury)).toBeTruthy();
    await tapPress(button);
    expect(sent.length).toBe(0);
    await holdPress(button);
    await waitFor(() => expect(sent.length).toBe(1));
    expect(sent[0]!.length).toBe(1);
    const tx = (await sent[0]![0]!.tx()) as { to: string; value: bigint; data: `0x${string}` };
    expect(tx.to).toBe(OPENER);
    expect(tx.value).toBe(FEE);
    const { args } = decodeFunctionData({ abi: POOL_OPENER_ABI, data: tx.data });
    // WHYPE sorts first; the 0.3% tier is the default.
    expect([String(args[0]).toLowerCase(), String(args[1]).toLowerCase(), args[2]]).toEqual([WHYPE.toLowerCase(), PEPE, 3000]);
    expect(await screen.findByTestId('hyperevm-open-landed')).toHaveTextContent('Your pool is open.');
  });

  it('it opens empty: the tank is sealed and dry, and the form says so and that its price is not checked', async () => {
    renderCard();
    fireEvent.change(await screen.findByTestId('hyperevm-open-price'), { target: { value: '0.001' } });
    const tank = screen.getByTestId('hyperevm-open-tank');
    expect(tank).toHaveAttribute('data-sealed');
    expect([tank.dataset.levelA, tank.dataset.levelB]).toEqual(['0.000', '0.000']);
    expect(figure(form(), 'It holds')).toBe('nothing yet');
    expectTold(form(), 'Not checked against a market: you set the first price', /loses the difference/);
    expectTold(form(), 'Until you add, anyone can move its price for free', /check “Price now” before you add/);
  });

  it('reads the price back, and refuses "1,000" rather than open at 1', async () => {
    renderCard();
    const box = await screen.findByTestId('hyperevm-open-price');
    fireEvent.change(box, { target: { value: '1,000' } });
    await waitFor(() => expect(off()).toBe('No thousands marks: 1000, not 1,000'));
    fireEvent.change(box, { target: { value: '0.000000000123' } });
    expect(await within(screen.getByTestId('hyperevm-open-needle')).findByText('1 PEPE = 0.000000000123 HYPE')).toBeVisible();
  });

  it('refuses to send when the opener pays a treasury the site does not know', async () => {
    chainState.treasury = '0x00000000000000000000000000000000000BAD00';
    renderCard();
    fireEvent.change(await screen.findByTestId('hyperevm-open-price'), { target: { value: '0.001' } });
    await screen.findByTestId('hyperevm-open-block');
    expectTold(form(), 'Unknown treasury: nothing can be sent', 'This opener pays a treasury the site does not know. Nothing can be sent.');
    expect(off()).toBe('Unknown treasury: nothing can be sent');
  });

  it('a pool opened straight on the factory: it offers to list it for the fee at its own price, with no big blocks', async () => {
    chainState.poolOpen = true;
    chainState.bigBlocks = false; // a listing is small: it needs no big blocks
    const onAdd = vi.fn();
    renderCard(onAdd);
    const button = await screen.findByTestId('hyperevm-open-send');
    expectTold(form(), 'Open, but not on our list: list it for the same fee', /Opened straight on the factory, so it is not on the list/);
    // No "Add to it" until it is listed: a position in a pool off the list would not show on the site.
    expect(figure(form(), 'Price now')).toBe('1 HYPE = 1 PEPE');
    expect(screen.queryByText('Add to it')).toBeNull();
    await tapPress(button);
    expect(sent.length).toBe(0);
    await holdPress(button);
    await waitFor(() => expect(sent.length).toBe(1));
    const tx = (await sent[0]![0]!.tx()) as { to: string; value: bigint; data: `0x${string}` };
    expect([tx.to, tx.value]).toEqual([OPENER, FEE]);
    const d = decodeFunctionData({ abi: POOL_OPENER_ABI, data: tx.data });
    expect([d.functionName, String(d.args![0]).toLowerCase()]).toEqual(['list', POOL]);
  });

  it('a pool already on the list is neither opened nor listed again: it offers to add to it', async () => {
    chainState.poolOpen = true;
    const onAdd = vi.fn();
    renderCard(onAdd, [{ address: POOL, token0: { address: WHYPE, symbol: 'WHYPE', name: 'Wrapped HYPE', decimals: 18 }, token1: { address: PEPE, symbol: 'PEPE', name: 'Pepe', decimals: 18, unlisted: true }, fee: 3000, tickSpacing: 60, sqrtPriceX96: 1n << 96n, tick: 0, liquidity: 0n, reserve0: 0n, reserve1: 0n, venueShare0: 6, venueShare1: 6 }]);
    const add = await screen.findByText('Add to it');
    expectTold(form(), 'Already open, and on the list below', /This pool is already open, and on the list below\./);
    fireEvent.click(add);
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('hyperevm-open-send')).toBeNull();
    expect(sent.length).toBe(0);
  });

  // CodeRabbit's review of #1350, 2026-11-28.
  it('the big-block setting can be checked again after it is switched on elsewhere, with no reload', async () => {
    chainState.bigBlocks = false;
    renderCard();
    fireEvent.change(await screen.findByTestId('hyperevm-open-price'), { target: { value: '0.001' } });
    const again = await screen.findByTestId('hyperevm-open-bigblocks-recheck');
    expect(off()).toBe('Turn on big blocks first');
    chainState.bigBlocks = true; // switched on in Hyperliquid, outside the site
    fireEvent.click(again);
    expect(await screen.findByTestId('hyperevm-open-send')).toBeEnabled();
    expect(screen.queryByTestId('hyperevm-open-bigblocks-recheck')).toBeNull();
  });

  it('a wallet switched under a press to one without big blocks sends nothing', async () => {
    const card = (s: unknown) => <OpenPoolCard venue={VENUE} opener={OPENER} pools={[]} send={s as never} onAdd={() => {}} onDone={() => {}} />;
    const { rerender } = render(card(send));
    fireEvent.change(screen.getByTestId('hyperevm-open-coin'), { target: { value: PEPE } });
    fireEvent.change(await screen.findByTestId('hyperevm-open-price'), { target: { value: '0.001' } });
    const button = await screen.findByTestId('hyperevm-open-send');
    const press = holdPress(button);
    chainState.bigBlocks = false;
    rerender(card({ ...send, address: '0x7000000000000000000000000000000000000008' }));
    await press;
    await waitFor(() => expect(off()).toBe('Turn on big blocks first'));
    expect(sent.length).toBe(0);
  });

  it('a coin that could not be read says so, never that it is not a coin', async () => {
    chainState.coinThrows = true;
    renderCard();
    await screen.findByTestId('hyperevm-open-block');
    expectTold(form(), 'Coin not read', /Could not read this coin just now\./);
    expect(screen.queryByText('No coin at this address')).toBeNull();
  });
});
