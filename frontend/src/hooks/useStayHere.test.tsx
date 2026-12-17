// Island answer forty §6 D, review of #1416: the router writes a change's history entry at the press and draws the
// page once its code is here. A press on the lit tab meanwhile took the change back by replacing that entry with
// this page's address: two entries of the same page, and the next Back seemed to do nothing.
import { afterEach, describe, it, expect } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { lazy, Suspense, type ComponentType } from 'react';
import { BrowserRouter, Link, Route, Routes, useNavigate } from 'react-router-dom';
import { useOwnLinkPress, useStayHere } from './useStayHere';

const Never = lazy(() => new Promise<{ default: ComponentType }>(() => {}));

function TabA() {
  const navigate = useNavigate();
  const stayHere = useStayHere();
  const ownLink = useOwnLinkPress();
  return (
    <div>
      <h1>Tab A</h1>
      <Link to="/a" onClick={(e) => ownLink('/a', e)}>A link</Link>
      <button type="button" onClick={() => navigate('/b')}>Tab B</button>
      <button type="button" onClick={() => stayHere()}>Tab A again</button>
    </div>
  );
}

function mount() {
  window.history.replaceState(null, '', '/a');
  render(
    <BrowserRouter>
      <Suspense fallback={<p>fallback</p>}>
        <Routes>
          <Route path="/a" element={<TabA />} />
          <Route path="/b" element={<Never />} />
        </Routes>
      </Suspense>
    </BrowserRouter>,
  );
  return (window.history.state as { idx: number }).idx;
}

const slot = () => (window.history.state as { idx: number }).idx;
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

afterEach(() => cleanup());

describe('useStayHere, in the browser’s own history', () => {
  it('takes back a change on its way through history: Back after it is never this page again', async () => {
    const start = mount();
    await press('Tab B');
    // The change wrote its entry at the press; the page on screen is still this one.
    expect(slot()).toBe(start + 1);
    expect(screen.getByRole('heading', { name: 'Tab A' })).toBeInTheDocument();
    await press('Tab A again');
    await waitFor(() => expect(slot()).toBe(start));
    expect(window.location.pathname).toBe('/a');
    expect(screen.getByRole('heading', { name: 'Tab A' })).toBeInTheDocument();
    expect(screen.queryByText('fallback')).toBeNull();
  });

  it('a plain press on a link to this page does the same; a press for a new tab leaves the change alone', async () => {
    const start = mount();
    await press('Tab B');
    await act(async () => { fireEvent.click(screen.getByRole('link', { name: 'A link' }), { ctrlKey: true }); });
    // A step through history lands a task later: give one the time to, before reading where it is.
    await act(async () => { await new Promise((r) => setTimeout(r, 100)); });
    expect(slot()).toBe(start + 1);
    await act(async () => { fireEvent.click(screen.getByRole('link', { name: 'A link' })); });
    await waitFor(() => expect(slot()).toBe(start));
    expect(window.location.pathname).toBe('/a');
  });

  it('with nothing on its way, stays on this page’s own entry', async () => {
    const start = mount();
    await press('Tab A again');
    expect(slot()).toBe(start);
    expect(window.location.pathname).toBe('/a');
    expect(screen.getByRole('heading', { name: 'Tab A' })).toBeInTheDocument();
  });
});
