// The Streamflow card: on the site, an old pool closed to new stakes, shown only to its members.
// It carries no "Send rewards" box (2026-12-18): a coin given to the staker fund goes into the
// ladder pool's rewards, not this pool's, so the box would mislead the people reading this card.
// And it never tells a visitor that anyone can top up its reward vault: that is a token account.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { Bungalow } from '../../lib/bungalows';

const DAY = 86_400;
const WEIGHT_SCALE = 1_000_000_000n;
const FUND = 'DJzJnSdybNQEBmrKJC17zJ4RJ7rHbXoznyrxwrhwDHqk';
const REWARD_VAULT = 'RewardVau1t11111111111111111111111111111111';
const BOBO_MINT = '4nV5gNwwP68zUDat26ySChREqVaQaLudfJBkSgEzpump';

const pool = () => ({
  address: 'PooLAddr1111111111111111111111111111111111',
  mint: BOBO_MINT,
  decimals: 6,
  tokenProgram: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  minDurationSecs: DAY,
  maxDurationSecs: 365 * DAY,
  minWeightScaled: WEIGHT_SCALE,
  maxWeightScaled: 5n * WEIGHT_SCALE,
  unstakePeriodSecs: 0,
  totalStakeRaw: 1_000_000_000n,
  totalEffectiveStakeRaw: 1_000_000_000n,
  rewardPools: [{
    address: 'Rp0', mint: BOBO_MINT, kind: 'fixed' as const, nonce: 0, vault: REWARD_VAULT,
    decimals: 6, fundedRaw: 5_000_000_000n, permissionless: true,
    rewardAmountRaw: '1000', rewardPeriodSecs: 86_400,
    fundedAmountRaw: null, claimedAmountRaw: null, claimPeriodSecs: 0,
    rateChangedAtTs: 1_788_241_201,
  }],
});

vi.mock('../solana/SolanaProviders', () => ({
  SolanaProviders: ({ children }: { children: React.ReactNode }) => children,
}));
const STAKER = { toBase58: () => 'StakerPk1111111111111111111111111111111111' };
vi.mock('@solana/wallet-adapter-react', () => ({
  useWallet: () => ({ publicKey: STAKER, wallet: { adapter: { publicKey: STAKER } }, connected: true }),
}));
vi.mock('../solana/useSolanaConnect', () => ({ useSolanaConnect: () => () => {} }));
vi.mock('../../lib/bungalowStaking', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/bungalowStaking')>()),
  readPool: vi.fn(async () => ({ ok: true as const, pool: pool() })),
  readEntries: vi.fn(async () => ({ ok: true as const, entries: [] })),
  readWalletBalance: vi.fn(async () => ({ ok: true as const, raw: 5_000_000_000n })),
}));
vi.mock('../RoomTorches', () => ({ RoomTorches: () => null }));

const { LighthousePoolLive } = await import('./LighthousePoolLive');

const ROOM = {
  id: 'bobo', name: 'BOBO', symbol: 'BOBO', chain: 'solana',
  stakePool: 'PooLAddr1111111111111111111111111111111111', address: BOBO_MINT,
} as unknown as Bungalow & { stakePool: string };

describe('the Streamflow card', () => {
  it('carries no staker fund box and never names the fund', async () => {
    const { container } = render(<LighthousePoolLive bungalow={ROOM} />);
    await screen.findByRole('region', { name: 'The lighthouse pool figures' });
    expect(container.querySelector('[data-staker-fund]')).toBeNull();
    expect(container.textContent).not.toContain(FUND);
    expect(container.textContent).not.toMatch(/staker fund/i);
  });

  it("never offers the pool's own reward vault as a place to send", async () => {
    render(<LighthousePoolLive bungalow={ROOM} />);
    await screen.findByRole('region', { name: 'The lighthouse pool figures' });
    const text = document.body.textContent ?? '';
    // The vault is shown only as a link to read it on Solscan, shortened, never whole.
    expect(text).not.toContain(REWARD_VAULT);
    expect(text).not.toMatch(/anyone can top it up/i);
    expect(text).toMatch(/Never send coins to the vault from a wallet/);
  });
});
