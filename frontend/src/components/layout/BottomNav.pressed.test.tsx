// Island answer forty §6 D: the old page stays on screen until the next one's code is here (PageSuspense.tsx).
// A press on the bar must not look dead meanwhile: its word lights at once, and the page it opens follows.
import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { lazy, Suspense, type ComponentType } from 'react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';

vi.mock('wagmi', () => ({ useAccount: () => ({ isConnected: false }) }));

import { BottomNav } from './BottomNav';

/** A page whose code arrives when the test says so. */
function later(heading: string) {
  let arrive!: () => void;
  const code = new Promise<{ default: ComponentType }>((resolve) => {
    arrive = () => resolve({ default: () => <h1>{heading}</h1> });
  });
  return { Page: lazy(() => code), arrive: () => act(async () => { arrive(); await code; }) };
}

function Back() {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate(-1)}>Back</button>;
}

function mount(Pools: ComponentType, Earn: ComponentType = () => <h1>Earn</h1>) {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Suspense fallback={<p>layout fallback</p>}>
        <Routes>
          <Route path="/" element={<h1>The home</h1>} />
          <Route path="/pools" element={<Pools />} />
          <Route path="/earn" element={<Earn />} />
        </Routes>
      </Suspense>
      <BottomNav />
      <Back />
    </MemoryRouter>,
  );
}

const lit = () =>
  screen
    .getAllByRole('link')
    .filter((a) => a.getAttribute('aria-current') === 'page')
    .map((a) => a.getAttribute('aria-label'));
const press = (name: string, init?: MouseEventInit) =>
  act(async () => {
    fireEvent.click(screen.getByRole('link', { name }), init);
  });

afterEach(() => cleanup());

describe('BottomNav: a press while the page it opens is on its way', () => {
  it('lights its word at once, over the old page still on screen, and the page follows', async () => {
    const pools = later('Liquidity pools.');
    mount(pools.Page);
    expect(lit()).toEqual(['Island']);
    await press('Add');
    expect(screen.getByRole('heading', { name: 'The home' })).toBeInTheDocument();
    expect(lit()).toEqual(['Add']);
    await pools.arrive();
    expect(screen.getByRole('heading', { name: 'Liquidity pools.' })).toBeInTheDocument();
    expect(lit()).toEqual(['Add']);
  });

  it('the last press is the one lit, and the page it opens is the one that arrives', async () => {
    const pools = later('Liquidity pools.');
    const earn = later('Earn');
    mount(pools.Page, earn.Page);
    await press('Add');
    await press('Earn');
    expect(lit()).toEqual(['Earn']);
    await earn.arrive();
    expect(screen.getByRole('heading', { name: 'Earn' })).toBeInTheDocument();
    expect(lit()).toEqual(['Earn']);
  });

  it('a press that opens the sheet over this page leaves this page’s word lit once the sheet is up', async () => {
    mount(later('Liquidity pools.').Page);
    await press('Swap');
    expect(screen.getByRole('heading', { name: 'The home' })).toBeInTheDocument();
    expect(lit()).toEqual(['Island']);
  });

  it('ends when the page it opened arrives: Back to the page it was made on lights that page’s word', async () => {
    const pools = later('Liquidity pools.');
    mount(pools.Page);
    await press('Add');
    await pools.arrive();
    expect(lit()).toEqual(['Add']);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Back' })); });
    expect(screen.getByRole('heading', { name: 'The home' })).toBeInTheDocument();
    expect(lit()).toEqual(['Island']);
  });

  it('a press on the page’s own word while another page is on its way takes that change back', async () => {
    const pools = later('Liquidity pools.');
    mount(pools.Page);
    await press('Add');
    await press('Island');
    await pools.arrive();
    expect(screen.getByRole('heading', { name: 'The home' })).toBeInTheDocument();
    expect(lit()).toEqual(['Island']);
  });

  it('a press that opens a new tab instead lights nothing here', async () => {
    const pools = later('Liquidity pools.');
    mount(pools.Page);
    await press('Add', { ctrlKey: true });
    expect(lit()).toEqual(['Island']);
  });
});
