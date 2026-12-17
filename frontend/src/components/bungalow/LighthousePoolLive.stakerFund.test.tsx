// The Streamflow card (a Solana room's pool with no ladder) carries the public staker fund as the
// ladder card does (owner, 2026-12-17), and no longer tells a visitor that anyone can top up the
// pool's own reward vault: that vault is a token account, and only the staker fund is a place to send.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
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
  it('leads with the staker fund, whole, above the pool figures', async () => {
    render(<LighthousePoolLive bungalow={ROOM} />);
    const figures = await screen.findByRole('region', { name: 'The lighthouse pool figures' });
    const box = screen.getByRole('region', { name: 'Send rewards to stakers' });
    expect(within(box).getByRole('heading', { level: 2 })).toBeTruthy();
    expect(within(box).getByTestId('staker-fund-address').textContent).toBe(FUND);
    expect(within(box).getByText(/BOBO sent here goes to BOBO stakers/)).toBeTruthy();
    expect(box.compareDocumentPosition(figures) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("never offers the pool's own reward vault as a place to send", async () => {
    render(<LighthousePoolLive bungalow={ROOM} />);
    await screen.findByRole('region', { name: 'The lighthouse pool figures' });
    const text = document.body.textContent ?? '';
    // The vault is shown only as a link to read it on Solscan, shortened, never whole.
    expect(text).not.toContain(REWARD_VAULT);
    expect(text).not.toMatch(/anyone can top it up/i);
    expect(text).toMatch(/send to the staker fund above, never to this vault/);
  });
});
