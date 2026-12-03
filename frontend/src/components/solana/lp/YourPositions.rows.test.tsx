// Island answer forty, §3 piece 2 and §6 A. The owner, 11-28, after he tapped Add on his phone: "the way it
// displays current positions makes it not intuitive to find the actual pools to add to". His wallet held a
// share in five pools, each a card longer than his screen, so five long cards stood between him and the list
// of pools. Each position is now one short row with its brick, lit (it is his), the long card one tap in.
// The order stays the owner's: what a holder has comes first, above every pool (SolanaLpSection.tsx).
// The readers are fakes: no chain here.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PublicKey } from '@solana/web3.js';
import { ledgerFigures } from '../../../lib/solana/lp/ledger';
import type { PoolView } from '../../../lib/solana/lp/poolFinder';
import type { Position } from '../../../lib/solana/lp/positions';
import { buildPool, key, viewOf } from '../../../lib/solana/lp/testkit.fixture';
import { BAYLA_MINT, type TokenSafety } from '../../../lib/solana/lp/tokenSafety';
import { hueOf } from '../../../lib/floorMoment';
import { LP_PROGRAM } from './fakeLpWriteApi.fixture';
import type { LpReaders } from './readers';
import { YourPositions } from './YourPositions';

const wallet = vi.hoisted(() => ({ publicKey: null as null | PublicKey, signTransaction: undefined, signMessage: undefined, connecting: false, wallet: null }));
const conn = vi.hoisted(() => ({ connection: { rpcEndpoint: 'fake' } }));
vi.mock('@solana/wallet-adapter-react', () => ({ useWallet: () => wallet, useConnection: () => conn }));
vi.mock('../SolanaConnectButton', () => ({ SolanaConnectButton: () => <button type="button">Connect Solana Wallet</button> }));
// web3's address derivation does not run under jsdom (PoolFinder.findable.test.tsx precedent).
vi.mock('../../../lib/solana/cpswap/program', async (orig) => {
  const { PublicKey: Key } = await import('@solana/web3.js');
  return { ...(await orig<typeof import('../../../lib/solana/cpswap/program')>()), publicTierConfig: () => new Key(new Uint8Array(32).fill(41)) };
});

const OWNER = key();
const SOL = 10n ** 9n;
const TOK = 10n ** 6n;
const NOW = 1_793_677_000;

function view(mint: PublicKey): PoolView {
  const b = buildPool({ plain: true, mint, configIndex: 1, quoteReserve: 10n * SOL, tokenReserve: 1_000n * TOK, lpSupply: 100n * SOL, openTime: 1n });
  return viewOf(b, { sol: 10n * SOL, tok: 1_000n * TOK });
}

const token = (mint: string, symbol: string): TokenSafety => ({
  kind: 'read', mint, verdict: 'ok', blocks: [], warnings: [], name: symbol, symbol, metadataSource: 'metaplex',
  facts: { program: 'spl-token', mintAuthority: null, freezeAuthority: null, supply: 1n, decimals: 6, isInitialized: true, extensions: [], metadataPointer: null, tokenMetadata: null },
} as TokenSafety);

/** `pct` of the pool's hundred shares. */
function position(v: PoolView, pct: number): Position {
  const lp = (100n * SOL * BigInt(pct)) / 100n;
  const coin = (v.quoteReserve * BigInt(pct)) / 100n;
  const tok = (1_000n * TOK * BigInt(pct)) / 100n;
  return {
    lpMint: v.snapshot.pool.lpMint, lpAccount: key().toBase58(), lpAmount: lp, placement: 'found', placementDetail: null,
    pool: { kind: 'pool', view: v },
    value: v.quoteIsToken0 ? { token0: coin, token1: tok, sharePct: pct } : { token0: tok, token1: coin, sharePct: pct },
    tooSmall: false,
  };
}

const CORN = key();
const SYMBOLS = new Map([[BAYLA_MINT, 'BAYLA'], [CORN.toBase58(), 'CORN']]);

function readers(ps: Position[]): LpReaders {
  return {
    programId: LP_PROGRAM,
    safety: vi.fn(async (mints: string[]) => new Map(mints.map((m) => [m, token(m, SYMBOLS.get(m) ?? 'X')]))),
    findPools: vi.fn(async () => ({ kind: 'unread' as const, detail: 'not asked here', index: { kind: 'unread' as const, detail: 'not asked here' } })),
    outsidePrice: vi.fn(async () => ({ kind: 'unread' as const, detail: 'not asked here' })),
    positions: vi.fn(async () => ({ kind: 'ok' as const, positions: ps, chainNow: BigInt(NOW), totalShares: ps.length })),
    feeTiers: vi.fn(async () => ({ kind: 'ok' as const, openingDeposits: null, tiers: [] })),
    wallet: vi.fn(async () => ({ kind: 'unread' as const, detail: 'not asked here' })),
    placeShareOnChain: vi.fn(async () => ({ kind: 'not-found' as const })),
    ledger: vi.fn(async (_share: unknown, v: PoolView) => ledgerFigures([], v, 0n, false)),
  } as LpReaders;
}

async function rows(): Promise<HTMLElement[]> {
  const bayla = position(view(new PublicKey(BAYLA_MINT)), 10);
  const corn = position(view(CORN), 5);
  render(<YourPositions readers={readers([bayla, corn])} owner={OWNER} />);
  await waitFor(() => expect(screen.getAllByTestId('lp-position')).toHaveLength(2));
  return screen.getAllByTestId('lp-position');
}

beforeEach(() => {
  wallet.publicKey = OWNER;
});
afterEach(() => cleanup());

describe('each position is one short row, its long card one tap in', () => {
  it('a row: its brick lit, the pair and the share, and nothing else before a tap', async () => {
    const [bayla, corn] = await rows();
    for (const [li, pair, share] of [[bayla!, 'BAYLA / SOL', '10.0000%'], [corn!, 'CORN / SOL', '5.0000%']] as const) {
      const row = within(li).getByTestId('lp-position-row');
      expect(row.tagName).toBe('SUMMARY');
      expect(within(row).getByRole('heading', { level: 3 })).toHaveTextContent(pair);
      expect(row).toHaveTextContent(share);
      const brick = within(row).getByTestId('lp-brick');
      expect(brick.getAttribute('data-lit')).toBe('true');
      // The long card is folded: the row's own fold holds it, closed.
      const fold = row.parentElement as HTMLDetailsElement;
      expect(fold.tagName).toBe('DETAILS');
      expect(fold.open).toBe(false);
      expect(fold.contains(within(li).getByTestId('lp-fees-in-shares'))).toBe(true);
      expect(row.contains(within(li).getByTestId('lp-fees-in-shares'))).toBe(false);
    }
  });

  it('the brick is lit in the coin’s own hue: Bayla’s green on hers, a coin with no room in its mint’s', async () => {
    const [bayla, corn] = await rows();
    const glow = (li: HTMLElement) => within(li).getByTestId('lp-brick').style.boxShadow.replace(/\s/g, '');
    expect(glow(bayla!)).toContain(hueOf('BAYLA').rgb.join(','));
    // A coin with no room is lit from its mint: a copy that calls itself BAYLA never wears her green.
    expect(glow(corn!)).toContain(hueOf(CORN.toBase58()).rgb.join(','));
    expect(glow(corn!)).not.toContain(hueOf('CORN').rgb.join(','));
  });

  it('a tap on the row opens its long card, and another closes it', async () => {
    const [bayla] = await rows();
    const row = within(bayla!).getByTestId('lp-position-row');
    const fold = row.parentElement as HTMLDetailsElement;
    fireEvent.click(row);
    await waitFor(() => expect(fold.open).toBe(true));
    fireEvent.click(row);
    await waitFor(() => expect(fold.open).toBe(false));
  });

  it('the row is a short one: its words are the pair, its fee tier and the share, nothing more', async () => {
    const [bayla] = await rows();
    const row = within(bayla!).getByTestId('lp-position-row');
    const heading = within(row).getByRole('heading', { level: 3 }).textContent!;
    expect(heading).toMatch(/^BAYLA \/ SOL · /);
    expect(row.textContent).toBe(`${heading}10.0000%`);
  });
});
