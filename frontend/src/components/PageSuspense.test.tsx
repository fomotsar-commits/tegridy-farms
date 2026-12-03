// Island answer forty §6 D (the owner, 2026-11-12: "still has glitch"). From the home a tap on Add showed the bars
// over an empty screen, then a strip over a loading ring, while the next page's code arrived. A page change now keeps
// the old page on screen until the new one's code is all here; only the tab's first page draws its own fallback.
import { describe, it, expect, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { NavSection } from '../lib/navConfig';
import { SectionHost } from '../pages/SectionHost';
import { resetPageMountedForTests, useMarksPagesMounted } from '../lib/pageMounted';
import { pageVariants } from '../lib/motion';
import { PageSuspense } from './PageSuspense';

/** A page whose code arrives when the test says so. */
function later(make: () => ComponentType) {
  let arrive!: () => void;
  const code = new Promise<{ default: ComponentType }>((resolve) => {
    arrive = () => resolve({ default: make() });
  });
  return {
    Page: lazy(() => code),
    arrive: () =>
      act(async () => {
        arrive();
        await code;
      }),
  };
}

const HOME = () => (
  <div>
    <h1>The home</h1>
    <Link to="/pools">Add</Link>
  </div>
);

/** The page's wrapper, keyed by its path as PageTransition is: each page change mounts the new page afresh. */
function Keyed({ children }: { children: ReactNode }) {
  return <div key={useLocation().pathname}>{children}</div>;
}

/** As the app is drawn: one boundary mounted with the layout, outside the keyed wrapper (AppLayout.tsx). */
function app(initial: string, pools: ComponentType) {
  const Pools = pools;
  return render(
    <MemoryRouter initialEntries={[initial]}>
      <Suspense fallback={<p>layout fallback</p>}>
        <Keyed>
          <Routes>
            <Route path="/" element={<PageSuspense fallback={<p>home frame</p>}><HOME /></PageSuspense>} />
            <Route path="/pools" element={<PageSuspense fallback={<p>pools frame</p>}><Pools /></PageSuspense>} />
          </Routes>
        </Keyed>
      </Suspense>
    </MemoryRouter>,
  );
}

const tap = (name: string) => act(async () => { fireEvent.click(screen.getByRole('link', { name })); });
const nothingBetween = () => {
  expect(screen.queryByText('pools frame')).toBeNull();
  expect(screen.queryByText('layout fallback')).toBeNull();
  expect(screen.queryByText('panel skeleton')).toBeNull();
};

beforeEach(() => {
  resetPageMountedForTests();
});

describe('PageSuspense', () => {
  it('the first page of the tab draws its own fallback, its first frame, while its code arrives', async () => {
    const pools = later(() => () => <h1>Liquidity pools.</h1>);
    app('/pools', pools.Page);
    expect(screen.getByText('pools frame')).toBeInTheDocument();
    await pools.arrive();
    expect(screen.getByRole('heading', { name: 'Liquidity pools.' })).toBeInTheDocument();
    expect(screen.queryByText('pools frame')).toBeNull();
  });

  it('a page change keeps the old page on screen until the next page’s code is here, and draws nothing between', async () => {
    const pools = later(() => () => <h1>Liquidity pools.</h1>);
    app('/', pools.Page);
    expect(screen.getByRole('heading', { name: 'The home' })).toBeInTheDocument();
    await tap('Add');
    expect(screen.getByRole('heading', { name: 'The home' })).toBeInTheDocument();
    nothingBetween();
    await pools.arrive();
    expect(screen.getByRole('heading', { name: 'Liquidity pools.' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'The home' })).toBeNull();
  });

  it('a tab host the change mounts arrives whole: the old page stays until the host’s panel is here too', async () => {
    const SECTION: NavSection = { heading: 'Pools', hub: '/pools', items: [{ to: '/pools', label: 'Add / Remove' }] };
    const panel = later(() => () => <h1>Liquidity pools.</h1>);
    const host = later(() => () => <SectionHost section={SECTION} idPrefix="pools" ariaLabel="Liquidity sections" panels={{ '/pools': panel.Page }} fallbacks={{ '/pools': <p>panel skeleton</p> }} />);
    app('/', host.Page);
    await tap('Add');
    await host.arrive();
    // The host's code is here and its panel's is not: still the home, no strip over a skeleton.
    expect(screen.getByRole('heading', { name: 'The home' })).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).toBeNull();
    nothingBetween();
    await panel.arrive();
    expect(screen.getByRole('heading', { name: 'Liquidity pools.' })).toBeInTheDocument();
    expect(screen.getByRole('tablist')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'The home' })).toBeNull();
  });
});

describe('a first page with no PageSuspense of its own', () => {
  // A direct visit to an address no route names draws the 404, which has none (review of #1416). The layout marks
  // the first page itself, so the next change holds the 404 like any other page.
  function Layout({ children }: { children: ReactNode }) {
    useMarksPagesMounted();
    return <>{children}</>;
  }
  it('the 404 stays on screen until the next page’s code is here', async () => {
    const pools = later(() => () => <h1>Liquidity pools.</h1>);
    const Pools = pools.Page;
    render(
      <MemoryRouter initialEntries={['/nowhere']}>
        <Layout>
          <Suspense fallback={<p>layout fallback</p>}>
            <Keyed>
              <Routes>
                <Route path="/pools" element={<PageSuspense fallback={<p>pools frame</p>}><Pools /></PageSuspense>} />
                <Route path="*" element={<div><h1>404</h1><Link to="/pools">Add</Link></div>} />
              </Routes>
            </Keyed>
          </Suspense>
        </Layout>
      </MemoryRouter>,
    );
    await tap('Add');
    expect(screen.getByRole('heading', { name: '404' })).toBeInTheDocument();
    nothingBetween();
    await pools.arrive();
    expect(screen.getByRole('heading', { name: 'Liquidity pools.' })).toBeInTheDocument();
  });
});

describe('the page that arrives', () => {
  // Held until it is ready, it then replaced the old page at opacity 0: a dark frame or five between them
  // (frames-blank, after, WebKit at 390). It still settles in, from a page that is already there.
  it('settles in from a page already on screen, never from an empty one', () => {
    const initial = pageVariants.initial as { opacity: number; y: number };
    expect(initial.opacity).toBeGreaterThanOrEqual(0.5);
    expect(initial.y).toBeGreaterThan(0);
  });
});

describe('where the app draws its pages', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), 'src', p), 'utf-8');

  it('every page inside the layout arrives through PageSuspense, never a boundary of its own', () => {
    const app = read('App.tsx');
    const layout = app.slice(app.indexOf('<Route element={<AppLayout />}>'), app.indexOf('</Routes>'));
    expect(layout).toContain('<PageSuspense fallback={<FirstFrame />}><HomePage /></PageSuspense>');
    expect(layout).not.toContain('<Suspense');
    for (const helper of ['function EarnPoolRoute()', 'function SwapRoute()']) {
      const body = app.slice(app.indexOf(helper), app.indexOf('\n}\n', app.indexOf(helper)));
      expect(body, helper).toContain('<PageSuspense fallback=');
      expect(body, helper).not.toContain('<Suspense');
    }
  });

  it('the layout holds one boundary outside the page’s keyed wrapper', () => {
    const layout = read('components/layout/AppLayout.tsx');
    expect(layout).toMatch(/<Suspense fallback=\{<PageSkeleton \/>\}>\s*<PageTransition pathname=\{location\.pathname\}>/);
  });

  it('the layout marks its first page, whatever it is', () => {
    expect(read('components/layout/AppLayout.tsx')).toMatch(/\n\s+useMarksPagesMounted\(\);/);
  });

  it('every tab host’s lit tab takes back a change on its way, never a bare return', () => {
    for (const host of ['pages/SectionHost.tsx', 'pages/InfoPage.tsx', 'pages/LearnPage.tsx', 'pages/ActivityPage.tsx']) {
      const source = read(host);
      expect(source, host).toContain('useStayHere()');
      expect(source, host).not.toMatch(/if \([\w.]+ === [\w.]+\) return;/);
    }
  });

  it('both bars’ words take back a change on its way as the lit tab does', () => {
    for (const bar of ['components/layout/BottomNav.tsx', 'components/layout/TopNav.tsx']) {
      expect(read(bar), bar).toContain('useOwnLinkPress()');
      expect(read(bar), bar).toContain('ownLink(to, e)');
    }
  });

  it('a tab host’s panel arrives through PageSuspense', () => {
    for (const host of ['pages/SectionHost.tsx', 'pages/TradeHostPage.tsx', 'pages/LearnPage.tsx', 'pages/InfoPage.tsx', 'pages/ActivityPage.tsx']) {
      const source = read(host);
      expect(source, host).toContain('<PageSuspense fallback=');
      expect(source, host).not.toContain('<Suspense');
    }
  });
});
