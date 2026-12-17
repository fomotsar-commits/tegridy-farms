// Every page view is sent from one place (AppLayout, usePageViews) and named one way, by the
// shape of its address (lib/pageName.ts). Before 2026-12-16 each page sent its own, by names
// in two styles, `/launch` from two pages, and the home page, the island rooms and the Add
// or Buy sheet sent none: the rooms are where the swaps had moved.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEffect } from 'react';
import { act, render } from '@testing-library/react';
import { MemoryRouter, Navigate, Route, Routes, useNavigate, type NavigateFunction } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { trackPageView } from '../lib/analytics';
import { pageNameOf, sheetViewOf } from '../lib/pageName';
import { PAGE_SETTLE_MS, usePageViews } from './usePageViews';

vi.mock('../lib/analytics', () => ({ trackPageView: vi.fn() }));
const viewed = vi.mocked(trackPageView);

describe('a page is named by the shape of its address', () => {
  it.each([
    ['/', '/'],
    ['', '/'],
    ['/bayla', '/bayla'],
    ['/BAYLA/', '/bayla'],
    ['/swap', '/swap'],
    ['/earn/toweli', '/earn/:id'],
    ['/curve-launch/7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump', '/curve-launch/:id'],
    ['/eth-curve/0x0000000000000000000000000000000000000000/extra', '/eth-curve/:id'],
    ['/7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump', '/:other'],
    // The shortest Solana address (32) and 40 hex: lowercased, they are still addresses.
    ['/11111111111111111111111111111111', '/:other'],
    ['/0123456789abcdef0123456789abcdef01234567', '/:other'],
    ['/launch-simulator', '/launch-simulator'],
    ['/wp-login.php', '/:other'],
  ])('%s is %s', (path, name) => {
    expect(pageNameOf(path)).toBe(name);
  });

  it('the sheet is named by its own parameter; nothing else of the query is kept', () => {
    expect(sheetViewOf('?sheet=buy&coin=bayla&net=solana')).toBe('buy');
    expect(sheetViewOf('?sheet=add')).toBe('add');
    expect(sheetViewOf('?sheet=vwap')).toBe('vwap');
    expect(sheetViewOf('?sheet=other')).toBeNull();
    expect(sheetViewOf('?in=So11111111111111111111111111111111111111112')).toBeNull();
  });
});

const nav: { go: NavigateFunction } = { go: () => undefined };
function Views() {
  usePageViews();
  const go = useNavigate();
  useEffect(() => {
    nav.go = go;
  }, [go]);
  return null;
}

function app(at: string) {
  return render(
    <MemoryRouter initialEntries={[at]}>
      <Routes>
        <Route path="*" element={<Views />} />
        <Route path="trade" element={<><Views /><Navigate to="/swap" replace /></>} />
        <Route path="pools" element={<><Views /><Navigate to="/bayla?sheet=add&coin=bayla" replace /></>} />
      </Routes>
    </MemoryRouter>,
  );
}

const sent = () => viewed.mock.calls.map((c) => c[0]);
const settle = () => act(() => vi.advanceTimersByTime(PAGE_SETTLE_MS));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('every page view is sent from the layout', () => {
  it('the home page and an island room each count, once they have stood', () => {
    app('/');
    expect(sent()).toEqual([]);
    settle();
    act(() => nav.go('/bayla'));
    settle();
    expect(sent()).toEqual(['/', '/bayla']);
  });

  it('opening the Add or Buy sheet counts it; closing it is no new visit to the page under it', () => {
    app('/bayla');
    settle();
    act(() => nav.go('/bayla?sheet=buy&coin=bayla'));
    settle();
    act(() => nav.go('/bayla'));
    settle();
    expect(sent()).toEqual(['/bayla', '/bayla?sheet=buy']);
  });

  it('a redirect is not a visit: only where it lands counts', () => {
    app('/trade');
    settle();
    expect(sent()).toEqual(['/swap']);
  });

  it('an island deep link that becomes a sheet counts the room and the sheet, not /pools', () => {
    app('/pools?mint=7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump&task=add');
    settle();
    expect(sent()).toEqual(['/bayla', '/bayla?sheet=add']);
  });

  it('a change of query that is not the sheet counts nothing', () => {
    app('/swap');
    settle();
    act(() => nav.go('/swap?in=So11111111111111111111111111111111111111112'));
    settle();
    expect(sent()).toEqual(['/swap']);
  });
});

// The one place: the layout calls it, and no page sends one of its own.
describe('no page sends a page view of its own', () => {
  const src = (p: string) => readFileSync(join(process.cwd(), 'src', p), 'utf8');

  it('AppLayout runs usePageViews', () => {
    expect(src('components/layout/AppLayout.tsx')).toMatch(/\busePageViews\(\);/);
  });

  it('trackPageView is called from usePageViews alone', async () => {
    const { readdirSync } = await import('node:fs');
    const walk = (dir: string, acc: string[] = []): string[] => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p, acc);
        else if (/\.(tsx?|jsx?)$/.test(e.name) && !/\.test\./.test(e.name)) acc.push(p);
      }
      return acc;
    };
    const callers = walk(join(process.cwd(), 'src')).filter((f) => /\btrackPageView\(/.test(readFileSync(f, 'utf8')));
    expect(callers.map((f) => f.slice(join(process.cwd(), 'src').length + 1).replace(/\\/g, '/')).sort()).toEqual(['hooks/usePageViews.ts', 'lib/analytics.ts']);
  });
});
