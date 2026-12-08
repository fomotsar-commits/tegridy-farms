import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('../components/xwallet/XWalletPrivy', () => ({
  default: ({ appId }: { appId: string }) => <p data-testid="privy-part">{appId}</p>,
}));

import XWalletPage from './XWalletPage';

afterEach(() => vi.unstubAllEnvs());

describe('XWalletPage', () => {
  it("with an App ID, loads Privy's part with it", async () => {
    vi.stubEnv('VITE_PRIVY_APP_ID', 'clappid12345');
    render(<XWalletPage />);
    expect(await screen.findByTestId('privy-part')).toHaveTextContent('clappid12345');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Take your X wallet with you');
  });

  it("without a usable App ID, says X sign-in is not set up and loads nothing of Privy's", async () => {
    vi.stubEnv('VITE_PRIVY_APP_ID', 'bad id');
    render(<XWalletPage />);
    expect(screen.getByText('X sign-in is not set up on this site.')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByTestId('privy-part')).toBeNull();
  });

  it("leaves by full loads only: Home and Back to Swap are plain links, so Privy's SDK goes with the page", () => {
    vi.stubEnv('VITE_PRIVY_APP_ID', 'clappid12345');
    render(<XWalletPage />);
    expect(screen.getByRole('link', { name: 'memetics.finance' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: 'Back to Swap' })).toHaveAttribute('href', '/solana');
  });

  it('says how it works in the small print, and has no em dash', async () => {
    vi.stubEnv('VITE_PRIVY_APP_ID', 'clappid12345');
    const { container } = render(<XWalletPage />);
    await screen.findByTestId('privy-part');
    expect(screen.getByTestId('x-wallet-how')).toHaveTextContent('This site never sees it, and this page signs nothing.');
    expect(container.textContent).not.toContain(String.fromCharCode(0x2014));
    expect(document.title).not.toContain(String.fromCharCode(0x2014));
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
