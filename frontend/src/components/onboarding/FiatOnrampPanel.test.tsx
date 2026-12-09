// HONESTY GUARD — the on-ramp surface must disclose its own state.
//
// The bug shape this pins: an unconfigured integration that renders nothing. A blank panel
// and a partner outage look identical to a user, and identical to an operator reviewing the
// deployment — which is how a venue ships a funnel wall it believes it fixed. So the
// unconfigured branch is required to SAY it is unconfigured, name the missing keys, and
// offer the path that needs no partner at all.
//
// The second pin is the fee sentence. `VITE_ONRAMP_PARTNER_FEE_BPS` mirrors a figure agreed
// inside the provider's dashboard, which this code cannot read. Unset therefore renders as
// "not declared here, the partner's checkout is authoritative" — never as no fee.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FiatOnrampPanel } from './FiatOnrampPanel';

const EVM = '0x7D2620243EdAd69Ec81A53c4A063B07995A4Bd7d';

function configureTransak() {
  vi.stubEnv('VITE_ONRAMP_TRANSAK_KEY', 'transak-key');
  vi.stubEnv('VITE_ONRAMP_TRANSAK_ENV', 'PRODUCTION');
}

function configureMoonPay() {
  vi.stubEnv('VITE_ONRAMP_MOONPAY_KEY', 'pk_live_moonkey');
  vi.stubEnv('VITE_ONRAMP_MOONPAY_SIGN_URL', '/api/aggregator?resource=ramp-sign');
}

beforeEach(() => vi.unstubAllEnvs());
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('with no partner configured', () => {
  it('says so in words, rather than rendering nothing', () => {
    render(<FiatOnrampPanel walletAddress={EVM} />);
    expect(screen.getByText(/not configured/i)).toBeTruthy();
  });

  it('renders no link to any partner — there is nothing to click', () => {
    const { container } = render(<FiatOnrampPanel walletAddress={EVM} />);
    expect(container.querySelectorAll('a').length).toBe(0);
    expect(container.querySelectorAll('iframe').length).toBe(0);
  });

  it('names the exact keys the operator is missing', () => {
    const { container } = render(<FiatOnrampPanel walletAddress={EVM} />);
    const text = container.textContent ?? '';
    for (const key of [
      'VITE_ONRAMP_TRANSAK_KEY',
      'VITE_ONRAMP_TRANSAK_ENV',
      'VITE_ONRAMP_MOONPAY_KEY',
      'VITE_ONRAMP_MOONPAY_SIGN_URL',
    ]) {
      expect(text).toContain(key);
    }
  });

  it('offers the path that needs no partner', () => {
    const { container } = render(<FiatOnrampPanel walletAddress={EVM} />);
    expect(container.textContent).toMatch(/sending eth from an exchange/i);
  });
});

describe('with a partner configured but no wallet', () => {
  it('asks for an address instead of guessing one, and links nowhere', () => {
    configureTransak();
    const { container } = render(<FiatOnrampPanel />);
    expect(screen.getByText(/connect a wallet first/i)).toBeTruthy();
    expect(container.querySelectorAll('a').length).toBe(0);
  });
});

describe('with a partner configured and a wallet connected', () => {
  it('hands off to the partner origin in a new tab, with noopener', () => {
    configureTransak();
    render(<FiatOnrampPanel walletAddress={EVM} />);
    const link = screen.getByRole('link', { name: /continue to transak/i }) as HTMLAnchorElement;
    // The origin is compared whole, never as a prefix: "https://global.transak.com.evil.io/"
    // starts with the partner's URL without being the partner, and this test exists to
    // catch exactly that mutation of the origin constant.
    expect(new URL(link.href).origin).toBe('https://global.transak.com');
    expect(link.target).toBe('_blank');
    expect(link.rel).toContain('noopener');
    expect(link.rel).toContain('noreferrer');
  });

  it('states that payment details are collected by the partner, not by the venue', () => {
    configureTransak();
    const { container } = render(<FiatOnrampPanel walletAddress={EVM} />);
    expect(container.textContent).toMatch(/never receives them/i);
  });

  it('embeds nothing — the partner is never rendered inside our chrome', () => {
    configureTransak();
    const { container } = render(<FiatOnrampPanel walletAddress={EVM} />);
    expect(container.querySelectorAll('iframe').length).toBe(0);
  });

  it('refuses an address that is not valid for the chain, and offers no link', () => {
    configureTransak();
    const { container } = render(<FiatOnrampPanel walletAddress="0xnope" />);
    expect(container.textContent).toMatch(/not a valid ethereum address/i);
    expect(container.querySelectorAll('a').length).toBe(0);
  });
});

describe('a signing partner surfaces its round-trip honestly', () => {
  it('offers no link until the handoff has been prepared', () => {
    configureMoonPay();
    const { container } = render(<FiatOnrampPanel walletAddress={EVM} />);
    expect(container.querySelectorAll('a').length).toBe(0);
    expect(screen.getByRole('button', { name: /prepare purchase with moonpay/i })).toBeTruthy();
  });

  it('reports an outage as an outage, and still offers no link', async () => {
    configureMoonPay();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 502, json: async () => ({}) }) as unknown as Response));
    const { container } = render(<FiatOnrampPanel walletAddress={EVM} />);
    fireEvent.click(screen.getByRole('button', { name: /prepare purchase/i }));
    await waitFor(() => expect(container.textContent).toMatch(/unavailable right now/i));
    // Answer eight, ruling 8: the venue's outage sentence is one sentence
    // ending and another beginning - "That is an outage", not a dash and
    // "this is". The claim under test is unchanged: an outage reads as an
    // outage, and no link is offered into one.
    expect(container.textContent).toMatch(/that is an outage/i);
    expect(container.querySelectorAll('a').length).toBe(0);
  });
});

describe('the partner fee is disclosed, and an unset dial is never a zero', () => {
  it('says the figure is not declared here when the dial is unset', () => {
    configureTransak();
    const { container } = render(<FiatOnrampPanel walletAddress={EVM} />);
    expect(container.textContent).toMatch(/not declared in this build/i);
    expect(container.textContent).not.toMatch(/no partner fee|fee of 0%/i);
  });

  it('renders the declared figure when the operator sets one', () => {
    configureTransak();
    vi.stubEnv('VITE_ONRAMP_PARTNER_FEE_BPS', '75');
    const { container } = render(<FiatOnrampPanel walletAddress={EVM} />);
    expect(container.textContent).toMatch(/partner fee of 0\.75%/i);
  });

  it('never presents the partner’s checkout total as this page’s own quote', () => {
    configureTransak();
    const { container } = render(<FiatOnrampPanel walletAddress={EVM} />);
    expect(container.textContent).toMatch(/nothing on this page is a quote/i);
  });
});

// The Solana swap's top-up (roadmap item 7, 2026-12-07): mounted when the SOL balance is
// short. Same partners and rules as above, in the house's short form, with no em dash.
describe("the Solana swap's card top-up", () => {
  // A valid base58 Solana address (the wrapped SOL mint): a fixture, never a wallet.
  const SOL_ADDRESS = 'So11111111111111111111111111111111111111112';
  const noDash = (el: HTMLElement) => expect(el.textContent).not.toContain('\u2014');

  it('with no partner switched on, says so and offers the no-partner path, with no link', () => {
    const { container } = render(<FiatOnrampPanel chain="solana" walletAddress={SOL_ADDRESS} />);
    const panel = screen.getByTestId('solana-top-up');
    expect(screen.getByRole('heading', { name: 'Top up with a card' })).toBeTruthy();
    expect(panel.textContent).toMatch(/not switched on here yet/);
    expect(panel.textContent).toMatch(/Send SOL to this wallet from an exchange or another wallet/);
    // The operator's keys sit in the small print, closed.
    const details = panel.querySelector('details')!;
    expect(details.hasAttribute('open')).toBe(false);
    expect(details.textContent).toContain('VITE_ONRAMP_TRANSAK_KEY');
    expect(container.querySelectorAll('a').length).toBe(0);
    noDash(panel);
  });

  it('with Transak, links to buy SOL straight into the connected Solana wallet, in a new tab', () => {
    configureTransak();
    render(<FiatOnrampPanel chain="solana" walletAddress={SOL_ADDRESS} />);
    const panel = screen.getByTestId('solana-top-up');
    expect(panel.textContent).toMatch(/Transak sells you SOL by card and sends it straight to this wallet\./);
    const link = screen.getByRole('link', { name: 'Buy SOL with Transak' }) as HTMLAnchorElement;
    const url = new URL(link.href);
    expect(url.origin).toBe('https://global.transak.com');
    expect(url.searchParams.get('walletAddress')).toBe(SOL_ADDRESS);
    expect(url.searchParams.get('cryptoCurrencyCode')).toBe('SOL');
    expect(url.searchParams.get('network')).toBe('solana');
    expect(link.target).toBe('_blank');
    expect(link.rel).toContain('noopener');
    noDash(panel);
  });

  it('refuses an Ethereum address: SOL sent there would be lost', () => {
    configureTransak();
    const { container } = render(<FiatOnrampPanel chain="solana" walletAddress={EVM} />);
    expect(container.textContent).toMatch(/not a Solana address/);
    expect(container.querySelectorAll('a').length).toBe(0);
  });

  it('says who pays whom: the partner pays this site its declared share, on top of their own fee', () => {
    configureTransak();
    vi.stubEnv('VITE_ONRAMP_PARTNER_FEE_BPS', '75');
    render(<FiatOnrampPanel chain="solana" walletAddress={SOL_ADDRESS} />);
    expect(screen.getByTestId('solana-top-up-fee').textContent).toBe(
      'You pay Transak. Transak sends the SOL and pays this site a 0.75% partner fee, added to their own fee. Their checkout shows every fee before you pay.',
    );
  });

  it('never states more than the 2% cap, and never reads an unset fee as none', () => {
    configureTransak();
    vi.stubEnv('VITE_ONRAMP_PARTNER_FEE_BPS', '500');
    const { unmount } = render(<FiatOnrampPanel chain="solana" walletAddress={SOL_ADDRESS} />);
    expect(screen.getByTestId('solana-top-up-fee').textContent).toMatch(/a 2% partner fee/);
    unmount();
    vi.stubEnv('VITE_ONRAMP_PARTNER_FEE_BPS', '');
    render(<FiatOnrampPanel chain="solana" walletAddress={SOL_ADDRESS} />);
    const line = screen.getByTestId('solana-top-up-fee').textContent ?? '';
    expect(line).toMatch(/any share for this site/);
    expect(line).not.toMatch(/no partner fee|0%/);
  });

  it('a declared zero says this site takes nothing', () => {
    configureTransak();
    vi.stubEnv('VITE_ONRAMP_PARTNER_FEE_BPS', '0');
    render(<FiatOnrampPanel chain="solana" walletAddress={SOL_ADDRESS} />);
    expect(screen.getByTestId('solana-top-up-fee').textContent).toMatch(/This site takes no partner fee\./);
  });
});
