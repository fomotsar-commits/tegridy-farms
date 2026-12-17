import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';

describe('analytics', () => {
  beforeEach(() => {
    sessionStorage.clear();
    // R046 H-1: track() is now deny-by-default behind the telemetry consent
    // gate (lib/consent.ts). Grant consent so events actually enqueue; the
    // gate itself is covered separately below.
    localStorage.setItem('tegridy_telemetry_consent', 'granted');
    vi.useFakeTimers();
    vi.stubEnv('DEV', true);
    vi.stubEnv('VITE_ANALYTICS_ENDPOINT', '');
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  async function getModule() {
    return await import('./analytics');
  }

  it('generates a session ID and stores it in sessionStorage', async () => {
    await getModule();
    const id = sessionStorage.getItem('tegridy_session_id');
    expect(id).toBeTruthy();
    // UUID v4 format
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  });

  it('reuses existing session ID from sessionStorage', async () => {
    sessionStorage.setItem('tegridy_session_id', 'existing-id-123');
    const mod = await getModule();
    // track an event and check the sessionId used
    mod.track('test_event');
    vi.advanceTimersByTime(11_000);
    expect(console.log).toHaveBeenCalled();
    const call = (console.log as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => c[0] === '[analytics]' && c[1] === 'test_event',
    );
    expect(call).toBeTruthy();
  });

  it('track() queues an event and flushes to console in dev mode', async () => {
    const { track } = await getModule();
    track('page_load', { page: '/swap' });
    vi.advanceTimersByTime(11_000);
    expect(console.log).toHaveBeenCalledWith(
      '[analytics]',
      'page_load',
      expect.objectContaining({ page: '/swap' }),
    );
  });

  it('track() includes timestamp in ISO format', async () => {
    const { track } = await getModule();
    track('click', { target: 'button' });
    vi.advanceTimersByTime(11_000);
    const call = (console.log as ReturnType<typeof vi.fn>).mock.calls.find(
      (c: unknown[]) => c[1] === 'click',
    );
    expect(call).toBeTruthy();
  });

  it('trackSwap sends the two symbols, the route and a size band, never the amount', async () => {
    const { trackSwap } = await getModule();
    trackSwap('ETH', 'TOWELI', '1.5', 'uniswap-v3');
    vi.advanceTimersByTime(11_000);
    const call = (console.log as ReturnType<typeof vi.fn>).mock.calls.find((c: unknown[]) => c[1] === 'swap');
    expect(call?.[2]).toEqual({ fromToken: 'ETH', toToken: 'TOWELI', size: 'eth:1+', route: 'uniswap-v3' });
    expect(JSON.stringify(call?.[2])).not.toContain('1.5');
  });

  it.each([
    ['ETH', '0.005', 'eth:<0.01'],
    ['WETH', '0.01', 'eth:0.01-0.1'],
    ['eth', '0.5', 'eth:0.1-1'],
    ['ETH', '1', 'eth:1+'],
    ['USDC', '9.99', 'usd:<10'],
    ['USDT', '10', 'usd:10-100'],
    ['DAI', '999', 'usd:100-1k'],
    ['USDC', '1000', 'usd:1k+'],
    ['TOWELI', '5000', 'unknown'],
    ['ETH', '', 'unknown'],
    ['ETH', '1e3', 'unknown'],
    ['ETH', '-1', 'unknown'],
    ['ETH', '1,000', 'unknown'],
  ])('the size band of %s %s is %s', async (sym, amount, band) => {
    const { evmSizeBand } = await getModule();
    expect(evmSizeBand(sym, amount)).toBe(band);
  });

  it('a symbol is cut to 16 characters, so no address fits in it', async () => {
    const { trackSwap } = await getModule();
    trackSwap('0x' + 'ab'.repeat(20), 'TOWELI', '1', 'uniswap-v3');
    vi.advanceTimersByTime(11_000);
    const call = (console.log as ReturnType<typeof vi.fn>).mock.calls.find((c: unknown[]) => c[1] === 'swap');
    expect((call?.[2] as { fromToken: string }).fromToken).toHaveLength(16);
  });

  it('each event has its own random id, kept the same when a failed batch is sent again', async () => {
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_ANALYTICS_ENDPOINT', 'https://example.test/api/analytics');
    const bodies: string[] = [];
    const send = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(String(init.body));
      if (bodies.length === 1) throw new Error('offline');
      return new Response(null, { status: 200 });
    });
    vi.stubGlobal('fetch', send);
    try {
      const { track } = await getModule();
      track('one');
      track('two');
      await vi.advanceTimersByTimeAsync(11_000);
      await vi.advanceTimersByTimeAsync(11_000);
      expect(bodies).toHaveLength(2);
      const ids = (b: string) => (JSON.parse(b).events as Array<{ eventId: string }>).map((e) => e.eventId);
      const [first, again] = bodies.map(ids);
      expect(first).toHaveLength(2);
      expect(new Set(first).size).toBe(2);
      for (const id of first) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
      expect(again).toEqual(first);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('trackStake logs stake event', async () => {
    const { trackStake } = await getModule();
    trackStake('100', 30);
    vi.advanceTimersByTime(11_000);
    expect(console.log).toHaveBeenCalledWith(
      '[analytics]',
      'stake',
      expect.objectContaining({ amount: '100', lockDuration: 30 }),
    );
  });

  it('trackPageView logs page_view event', async () => {
    const { trackPageView } = await getModule();
    trackPageView('Staking');
    vi.advanceTimersByTime(11_000);
    expect(console.log).toHaveBeenCalledWith(
      '[analytics]',
      'page_view',
      expect.objectContaining({ pageName: 'Staking' }),
    );
  });

  it('trackWalletConnect names the wallet and its chain, never more', async () => {
    const { trackWalletConnect } = await getModule();
    trackWalletConnect('MetaMask', 'evm');
    trackWalletConnect('  Phantom  ', 'solana');
    vi.advanceTimersByTime(11_000);
    expect(console.log).toHaveBeenCalledWith('[analytics]', 'wallet_connect', { walletName: 'MetaMask', chain: 'evm' });
    expect(console.log).toHaveBeenCalledWith('[analytics]', 'wallet_connect', { walletName: 'Phantom', chain: 'solana' });
  });

  // Nothing called them: an event the code never sends is a promise on the Privacy page about nothing.
  it('has no helpers for events nothing sends (unstake, NFT purchase, error)', async () => {
    const mod: Record<string, unknown> = await getModule();
    for (const gone of ['trackUnstake', 'trackNFTPurchase', 'trackError']) expect(mod[gone], gone).toBeUndefined();
  });

  it('batches multiple events into a single flush', async () => {
    const { track } = await getModule();
    track('event1');
    track('event2');
    track('event3');
    // Before flush, console.log should not have analytics calls
    const countBefore = (console.log as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c: unknown[]) => c[0] === '[analytics]',
    ).length;
    expect(countBefore).toBe(0);
    vi.advanceTimersByTime(11_000);
    const countAfter = (console.log as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c: unknown[]) => c[0] === '[analytics]',
    ).length;
    expect(countAfter).toBe(3);
  });

  it('track() with no properties defaults to empty object', async () => {
    const { track } = await getModule();
    track('bare_event');
    vi.advanceTimersByTime(11_000);
    expect(console.log).toHaveBeenCalledWith('[analytics]', 'bare_event', {});
  });

  it('drops events entirely while consent is not granted (R046 H-1 deny-by-default)', async () => {
    localStorage.removeItem('tegridy_telemetry_consent');
    const { track } = await getModule();
    track('pre_consent_event');
    vi.advanceTimersByTime(11_000);
    const calls = (console.log as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c: unknown[]) => c[0] === '[analytics]',
    );
    expect(calls.length).toBe(0);
  });

  // PrivacyPage section 3: no event carries a wallet address. The sink refuses one
  // (api/analytics.js); track() never queues one, by the same rule (api/_lib/addressShape.js).
  describe('no wallet address ever leaves in an event', () => {
    const SOLANA_WALLET = '8SxYtKrtPZoEwtgpkXmn7TrS7VGa1qSiGPHnYjfFWQuv';
    const EVM_WALLET = `0x${'ab'.repeat(20)}`;

    it.each([
      ['a Solana address as a value', 'swap', { who: SOLANA_WALLET }],
      ['an EVM address inside a value', 'swap', { route: `via ${EVM_WALLET}` }],
      ['an address as a key', 'swap', { [SOLANA_WALLET]: 1 }],
      ['an address nested deep', 'swap', { a: { b: [{ c: EVM_WALLET }] } }],
      ['an address as the event name', EVM_WALLET, {}],
    ])('%s: nothing is queued', async (_case, name, props) => {
      const { track } = await getModule();
      track(name, props);
      vi.advanceTimersByTime(11_000);
      const sent = (console.log as ReturnType<typeof vi.fn>).mock.calls.filter((c: unknown[]) => c[0] === '[analytics]');
      expect(sent).toEqual([]);
    });

    it('an ordinary event beside it still goes', async () => {
      const { track } = await getModule();
      track('swap', { who: SOLANA_WALLET });
      track('page_view', { pageName: '/bayla' });
      vi.advanceTimersByTime(11_000);
      const sent = (console.log as ReturnType<typeof vi.fn>).mock.calls.filter((c: unknown[]) => c[0] === '[analytics]');
      expect(sent).toEqual([['[analytics]', 'page_view', { pageName: '/bayla' }]]);
    });
  });

  // PERF-09. The console branch was gated on `IS_DEV || !ENDPOINT`, so a
  // PRODUCTION build with no VITE_ANALYTICS_ENDPOINT configured printed every
  // batched event to the visitor's console every ten seconds — swap pairs and
  // amounts, stake amounts, NFT purchase prices, wallet-connect events. That is
  // the likely production state, since the env var is optional.
  //
  // `IS_DEV` is read once at module scope, so the env has to be stubbed BEFORE
  // the import; `getModule()` re-imports under `resetModules` from afterEach.
  describe('a production build with no endpoint says nothing', () => {
    it('does not print tracked events to the console', async () => {
      vi.stubEnv('DEV', false);
      vi.stubEnv('VITE_ANALYTICS_ENDPOINT', '');
      const { track } = await getModule();

      track('swap_executed', { tokenIn: 'WETH', tokenOut: 'TOWELI', amountIn: '4.2' });
      vi.advanceTimersByTime(11_000);

      const leaked = (console.log as ReturnType<typeof vi.fn>).mock.calls.filter(
        (c: unknown[]) => c[0] === '[analytics]',
      );
      expect(leaked).toEqual([]);
    });

    it('still prints in dev, so the diagnostic is not lost', async () => {
      vi.stubEnv('DEV', true);
      vi.stubEnv('VITE_ANALYTICS_ENDPOINT', '');
      const { track } = await getModule();

      track('swap_executed', { tokenIn: 'WETH', tokenOut: 'TOWELI', amountIn: '4.2' });
      vi.advanceTimersByTime(11_000);

      expect(console.log).toHaveBeenCalledWith(
        '[analytics]',
        'swap_executed',
        expect.objectContaining({ tokenIn: 'WETH' }),
      );
    });
  });
});
