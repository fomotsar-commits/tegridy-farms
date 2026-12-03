// The island's answer forty §7 F, the owner's "take it": /read/<address> lands a stranger on the
// home with the sharer's reading in it (`?heat=`), and a stranger could take that number for their
// own. The card now says whose reading it is and asks for the visitor's own wallet: a heading and
// one line, over the number, only while the number on screen is the shared one and not the
// visitor's own connected wallet.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { parseHeatReading } from '../lib/heat/heatOracle';
import { setSolanaSurface } from '../lib/solanaSurface';
import { lastReading, setLastReading } from '../lib/heat/heatStore';

const SHARER = '0x279e7cff2dbc93ff1f5cae6cbd072f98d75987ca';
const VISITOR = '0xd71caf9fdbbd3dd7f974431edf7f9f2c7ba8f93a';
const SOL_SHARER = 'Upmhw8i6RSLXoj4yGzq9ZYLXb4UzZMRm7BSX8BxCdEd';
const SOL_VISITOR = 'So11111111111111111111111111111111111111112';
const HEADING = "0x279e7c...5987ca's reading";
const LINE = 'Not yours?';
const ASK = 'Read your own wallet';

const NOW = 1_788_700_000;
const AS_OF = NOW - 3600;

const h = vi.hoisted(() => ({
  address: undefined as string | undefined,
  fetchHeat: vi.fn(),
  warmest: (a: readonly string[]): Promise<string> => Promise.resolve(a[0]!),
}));

vi.mock('wagmi', () => ({ useAccount: () => ({ address: h.address }) }));
vi.mock('../lib/heat/flamesClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/heat/flamesClient')>();
  return { ...actual, fetchFlames: async () => null };
});
vi.mock('framer-motion', () => {
  const passthrough = new Proxy(
    {},
    { get: () => ({ children, ...props }: { children?: React.ReactNode }) => <div {...props}>{children}</div> },
  );
  return {
    m: passthrough,
    motion: passthrough,
    AnimatePresence: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  };
});
vi.mock('../lib/heat/heatClient', () => ({
  fetchHeat: (...args: unknown[]) => h.fetchHeat(...args),
  isSupportedHeatAddress: (a: string) => a.trim().length > 30,
  clearHeatCache: () => {},
  HeatUnavailableError: class HeatUnavailableError extends Error {},
}));
// Which of two connected wallets is warmer: settled at once unless a test holds it.
vi.mock('../lib/heat/connectedHeat', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/heat/connectedHeat')>()),
  warmestConnected: (a: readonly string[]) => h.warmest(a),
}));
vi.mock('../hooks/useIslandTorches', () => ({ useIslandTorches: () => ({ warming: 28 }) }));

const { HeatCard } = await import('./HeatCard');

/** The island's answer for `address`: an Elder of 1,694 days for the sharer, a Resident of 1,200 for anyone else. */
function reading(address: string) {
  const sharer = address.toLowerCase() === SHARER || address === SOL_SHARER;
  return parseHeatReading({
    address,
    degrees: sharer ? 1785.14 : 120.5,
    tier: sharer ? 'Elder' : 'Resident',
    is_cold: false,
    held_since_unix: AS_OF - (sharer ? 1694 : 1200) * 86_400,
    as_of_unix: AS_OF,
    token_count: 1,
    breakdown: [],
  });
}

function mount(props: { initialAddress?: string | null } = {}) {
  return render(
    <MemoryRouter>
      <HeatCard variant="embedded" lpDoors {...props} />
    </MemoryRouter>,
  );
}

const field = (c: HTMLElement) => c.querySelector('input') as HTMLInputElement;
const surfaceOwner = {};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
  h.address = undefined;
  h.warmest = (a) => Promise.resolve(a[0]!);
  setLastReading(null);
  h.fetchHeat.mockImplementation(async (a: string) => reading(a));
});

afterEach(() => {
  act(() => setSolanaSurface(surfaceOwner, null));
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('a shared reading says whose it is', () => {
  it('names the sharer over their number, and asks for the visitor’s own wallet', async () => {
    const { container } = mount({ initialAddress: SHARER });
    const heading = await screen.findByRole('heading', { name: HEADING });
    expect(screen.getByText(LINE)).toBeTruthy();
    expect(screen.getByRole('button', { name: ASK })).toBeTruthy();
    // Whose it is comes before the number it names.
    const text = container.textContent ?? '';
    expect(text.indexOf(HEADING)).toBeGreaterThan(-1);
    expect(text.indexOf(HEADING)).toBeLessThan(text.indexOf('1,694'));
    expect(heading.closest('form'), 'the heading sits in the field’s form').toBeNull();
  });

  it('is a heading and one line, nothing more', async () => {
    const { container } = mount({ initialAddress: SHARER });
    const heading = await screen.findByRole('heading', { name: HEADING });
    const block = heading.parentElement as HTMLElement;
    expect(block.children).toHaveLength(2);
    expect((block.textContent ?? '').replace(/\s+/g, ' ').trim()).toBe(`${HEADING}${LINE} ${ASK}`);
    expect(container.textContent).not.toMatch(/—/);
  });

  it('names a Solana sharer by its own short address, in its own case', async () => {
    mount({ initialAddress: SOL_SHARER });
    expect(await screen.findByRole('heading', { name: "Upmhw8i6...BxCdEd's reading" })).toBeTruthy();
  });

  it('says nothing over a wallet the visitor typed and read', async () => {
    const { container } = mount();
    fireEvent.change(field(container), { target: { value: SHARER } });
    fireEvent.submit(container.querySelector('form') as HTMLFormElement);
    await screen.findAllByText('Elder');
    expect(screen.queryByText(LINE)).toBeNull();
    expect(screen.queryByRole('heading', { name: HEADING })).toBeNull();
    // A read the visitor asked for is still the one Bayla's line speaks from.
    expect(lastReading()?.address).toBe(SHARER);
  });

  it('says nothing to the sharer opening their own link (Ethereum, any case)', async () => {
    h.address = `0x${SHARER.slice(2).toUpperCase()}`;
    mount({ initialAddress: SHARER });
    await screen.findAllByText('Elder');
    expect(screen.queryByText(LINE)).toBeNull();
    expect(lastReading()?.address).toBe(SHARER);
  });

  it('says nothing to the sharer opening their own link (Solana)', async () => {
    act(() => setSolanaSurface(surfaceOwner, { open: () => {}, address: SOL_SHARER, connecting: false }));
    mount({ initialAddress: SOL_SHARER });
    await screen.findAllByText('Elder');
    expect(screen.queryByText(LINE)).toBeNull();
    expect(lastReading()?.address).toBe(SOL_SHARER);
  });

  it('keeps a stranger’s reading on its own card: Bayla’s line and the launch door never get it', async () => {
    mount({ initialAddress: SHARER });
    await screen.findByRole('heading', { name: HEADING });
    expect(lastReading()).toBeNull();
  });

  it('the sharer’s Ethereum address typed back in another case is still theirs: the card says so, Bayla’s line never gets it', async () => {
    const { container } = mount({ initialAddress: SHARER });
    await screen.findByRole('heading', { name: HEADING });
    const upper = `0x${SHARER.slice(2).toUpperCase()}`;
    fireEvent.change(field(container), { target: { value: upper } });
    fireEvent.submit(container.querySelector('form') as HTMLFormElement);
    await waitFor(() => expect(h.fetchHeat).toHaveBeenCalledTimes(2));
    await act(async () => undefined);
    expect(h.fetchHeat).toHaveBeenLastCalledWith(upper, expect.anything());
    expect(screen.getByText(LINE)).toBeTruthy();
    expect(lastReading()).toBeNull();
  });

  it('still says it to a visitor whose connected wallet is another one', async () => {
    h.address = VISITOR;
    mount({ initialAddress: SHARER });
    expect(await screen.findByRole('heading', { name: HEADING })).toBeTruthy();
  });

  it('a Solana address of another case is another wallet', async () => {
    act(() => setSolanaSurface(surfaceOwner, { open: () => {}, address: SOL_SHARER.toLowerCase(), connecting: false }));
    mount({ initialAddress: SOL_SHARER });
    expect(await screen.findByRole('heading', { name: "Upmhw8i6...BxCdEd's reading" })).toBeTruthy();
  });

  it('leaves once the visitor reads another wallet', async () => {
    const { container } = mount({ initialAddress: SHARER });
    await screen.findByRole('heading', { name: HEADING });
    fireEvent.change(field(container), { target: { value: VISITOR } });
    fireEvent.submit(container.querySelector('form') as HTMLFormElement);
    await screen.findAllByText(/1,200/);
    expect(screen.queryByText(LINE)).toBeNull();
  });
});

describe('Read your own wallet', () => {
  it('with no wallet connected: takes the sharer’s number away, empties the field and gives it focus', async () => {
    const { container } = mount({ initialAddress: SHARER });
    await screen.findByRole('heading', { name: HEADING });
    fireEvent.click(screen.getByRole('button', { name: ASK }));
    expect(field(container).value).toBe('');
    expect(document.activeElement).toBe(field(container));
    expect(screen.queryByText(LINE)).toBeNull();
    expect(container.textContent).not.toMatch(/1,694/);
    // Never on the page anywhere: Bayla's line was never handed it.
    expect(lastReading()).toBeNull();
    // Nothing is read until the visitor gives a wallet.
    await new Promise((r) => setTimeout(r, 20));
    expect(h.fetchHeat).toHaveBeenCalledTimes(1);
  });

  it('with an address the visitor already typed: keeps it, takes the sharer’s number away, gives the field focus', async () => {
    const { container } = mount({ initialAddress: SHARER });
    await screen.findByRole('heading', { name: HEADING });
    fireEvent.change(field(container), { target: { value: VISITOR } });
    fireEvent.click(screen.getByRole('button', { name: ASK }));
    expect(field(container).value).toBe(VISITOR);
    expect(document.activeElement).toBe(field(container));
    expect(container.textContent).not.toMatch(/1,694/);
    await new Promise((r) => setTimeout(r, 20));
    expect(h.fetchHeat).toHaveBeenCalledTimes(1);
  });

  it('with two wallets connected and the warmer still being weighed: takes nothing away, then reads it', async () => {
    let pick: (a: string) => void = () => {};
    h.warmest = () => new Promise<string>((r) => { pick = r; });
    h.address = VISITOR;
    act(() => setSolanaSurface(surfaceOwner, { open: () => {}, address: SOL_VISITOR, connecting: false }));
    const { container } = mount({ initialAddress: SHARER });
    await screen.findByRole('heading', { name: HEADING });
    fireEvent.click(screen.getByRole('button', { name: ASK }));
    expect(field(container).value).toBe(SHARER);
    expect(container.textContent).toMatch(/1,694/);
    await act(async () => { pick(VISITOR); });
    await waitFor(() => expect(h.fetchHeat).toHaveBeenLastCalledWith(VISITOR, expect.anything()));
    await screen.findAllByText(/1,200/);
    expect(field(container).value).toBe(VISITOR);
  });

  it('with a wallet connected: reads that wallet, the visitor’s own number', async () => {
    h.address = VISITOR;
    const { container } = mount({ initialAddress: SHARER });
    await screen.findByRole('heading', { name: HEADING });
    fireEvent.click(screen.getByRole('button', { name: ASK }));
    await waitFor(() => expect(h.fetchHeat).toHaveBeenLastCalledWith(VISITOR, expect.anything()));
    await screen.findAllByText(/1,200/);
    expect(field(container).value).toBe(VISITOR);
    expect(lastReading()?.address).toBe(VISITOR);
    expect(screen.queryByText(LINE)).toBeNull();
    expect(container.textContent).not.toMatch(/1,694/);
  });
});
