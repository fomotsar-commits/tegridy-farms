import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('../components/xwallet/XWalletPrivy', () => ({
  default: ({ appId }: { appId: string }) => <p data-testid="privy-part">{appId}</p>,
}));

import XWalletPage from './XWalletPage';

const APP_ID = 'clappid123456789012345678';
const DIDNT_LOAD = 'Privy didn’t load. Reload the page to try again.';
const PRIVY_PART = '../components/xwallet/XWalletPrivy';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
});

describe('XWalletPage', () => {
  it("with an App ID, loads Privy's part with it", async () => {
    vi.stubEnv('VITE_PRIVY_APP_ID', APP_ID);
    render(<XWalletPage />);
    expect(await screen.findByTestId('privy-part')).toHaveTextContent(APP_ID);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Take your X wallet with you');
  });

  it.each(['bad id', 'clappid12345678901234567', 'clappid1234567890123456789'])(
    "with an App ID Privy would refuse (%s), says X sign-in is not set up and loads nothing of Privy's",
    async (raw) => {
      vi.stubEnv('VITE_PRIVY_APP_ID', raw);
      render(<XWalletPage />);
      expect(screen.getByText('X sign-in is not set up on this site.')).toBeInTheDocument();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(screen.queryByTestId('privy-part')).toBeNull();
    },
  );

  it("leaves by full loads only: Home and Back to Swap are plain links, so Privy's SDK goes with the page", () => {
    vi.stubEnv('VITE_PRIVY_APP_ID', APP_ID);
    render(<XWalletPage />);
    expect(screen.getByRole('link', { name: 'memetics.finance' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: 'Back to Swap' })).toHaveAttribute('href', '/solana');
  });

  it('says how it works in the small print, and has no em dash', async () => {
    vi.stubEnv('VITE_PRIVY_APP_ID', APP_ID);
    const { container } = render(<XWalletPage />);
    await screen.findByTestId('privy-part');
    const how = screen.getByTestId('x-wallet-how');
    expect(how).toHaveTextContent('Privy opens a sheet on this page.');
    expect(how).toHaveTextContent('this site never sees it, and this page signs nothing.');
    expect(how).toHaveTextContent('copy something else, so the key leaves your clipboard.');
    expect(container.textContent).not.toContain(String.fromCharCode(0x2014));
    expect(document.title).not.toContain(String.fromCharCode(0x2014));
  });
});

// Each test below loads the page afresh, with Privy's part answering its own way.
describe("XWalletPage: before and while Privy's code loads", () => {
  it("says Privy didn't load when Privy's code has not arrived in 20 seconds", async () => {
    vi.resetModules();
    vi.doMock(PRIVY_PART, () => new Promise(() => { /* never arrives */ }));
    vi.stubEnv('VITE_PRIVY_APP_ID', APP_ID);
    const { default: Page } = await import('./XWalletPage');
    vi.useFakeTimers();
    render(<Page />);
    expect(screen.getByRole('status')).toHaveTextContent('Opening Privy');
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(screen.getByRole('alert').textContent).toBe(DIDNT_LOAD);
  });

  it("says Privy didn't load when Privy's code fails to load", async () => {
    vi.resetModules();
    vi.doMock(PRIVY_PART, () => { throw new Error('chunk failed'); });
    vi.stubEnv('VITE_PRIVY_APP_ID', APP_ID);
    const { default: Page } = await import('./XWalletPage');
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(<Page />);
      expect((await screen.findByRole('alert')).textContent).toBe(DIDNT_LOAD);
    } finally {
      quiet.mockRestore();
    }
  });

  it("drops Privy's wallet-return words from the address before Privy's code loads", async () => {
    vi.resetModules();
    const searchAtLoad: string[] = [];
    vi.doMock(PRIVY_PART, () => {
      searchAtLoad.push(window.location.search);
      return { default: () => <p data-testid="privy-part">privy</p> };
    });
    vi.stubEnv('VITE_PRIVY_APP_ID', APP_ID);
    window.history.replaceState(null, '', '/x-wallet?privy_connector=solana_adapter&privy_wallet_client=phantom&privy_connect_only=true&ref=tweet#how');
    const { default: Page } = await import('./XWalletPage');
    render(<Page />);
    await screen.findByTestId('privy-part');
    expect(searchAtLoad).toEqual(['?ref=tweet']);
    expect(window.location.hash).toBe('#how');
  });
});

describe('App.tsx routes /x-wallet', () => {
  const app = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'App.tsx'), 'utf8');

  it('only in a build with an App ID: the page is imported behind the literal variable', () => {
    expect(app).toMatch(/const XWalletPage = import\.meta\.env\.VITE_PRIVY_APP_ID \? lazy\(\(\) => import\('\.\/pages\/XWalletPage'\)\) : null;/);
    expect(app).toMatch(/\{XWalletPage && \(\s*<Route path="x-wallet"/);
  });

  it("outside AppLayout, whose top bar would restore the X sign-in with Privy's other SDK", () => {
    const route = app.indexOf('<Route path="x-wallet"');
    const layout = app.indexOf('<Route element={<AppLayout />}>');
    expect(route).toBeGreaterThan(0);
    expect(layout).toBeGreaterThan(0);
    expect(route, '/x-wallet must be routed before (outside) the AppLayout route').toBeLessThan(layout);
  });
});
