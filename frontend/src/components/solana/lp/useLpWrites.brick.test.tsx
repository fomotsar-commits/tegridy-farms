// Review of #1400 (island answer forty, the add road): Bayla's line reads the wallet's brick in a room pool once
// and keeps the answer. A removal records no add, so a brick read lit stayed lit after its last share was taken
// out. Every liquidity flow that finishes (an add, a removal, a claim, an opening) reports it through this
// provider's `finished`, and that drops every brick held, so the next line reads the chain again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { PublicKey } from '@solana/web3.js';
import { LpWritesProvider, useLpWrites } from './useLpWrites';
import type { LpReaders } from './readers';
import { fakeLpApi, LP_PROGRAM, unusedGateRpc } from './fakeLpWriteApi.fixture';
import { resetBricksForTests, setBrickReaderForTests, useBrick, type Brick } from '../../../lib/brick';

const wallet = vi.hoisted(() => ({ publicKey: null as null | PublicKey, signTransaction: undefined, signMessage: undefined, connecting: false, wallet: null }));
const conn = vi.hoisted(() => ({ connection: { rpcEndpoint: 'fake' } }));
vi.mock('@solana/wallet-adapter-react', () => ({ useWallet: () => wallet, useConnection: () => conn }));

const OWNER = 'Upmhw8i6RSLXoj4yGzq9ZYLXb4UzZMRm7BSX8BxCdEd';
const POOL = 'ErvzV1NMZmcfAqZtGH4AQhYAjn77nJEworKK1mYPz5w4';

const readers = (): LpReaders => ({
  programId: LP_PROGRAM,
  safety: vi.fn(async () => new Map()),
  findPools: vi.fn(async () => ({ kind: 'unread' as const, detail: 'not asked here', index: { kind: 'unread' as const, detail: 'not asked here' } })),
  outsidePrice: vi.fn(async () => ({ kind: 'unread' as const, detail: 'not asked here' })),
  positions: vi.fn(async () => ({ kind: 'ok' as const, positions: [], chainNow: 1n, totalShares: 0 })),
  feeTiers: vi.fn(async () => ({ kind: 'ok' as const, openingDeposits: null, tiers: [] })),
  wallet: vi.fn(async () => ({ kind: 'unread' as const, detail: 'not asked here' })),
  placeShareOnChain: vi.fn(async () => ({ kind: 'not-found' as const })),
}) as LpReaders;

/** The brick a line would say, and the provider's own `finished`, as a panel calls it when its flow goes back to idle. */
function Probe() {
  const writes = useLpWrites();
  const brick = useBrick(OWNER, POOL);
  return (
    <>
      <p data-testid="brick">{brick ?? 'not read'}</p>
      <button type="button" onClick={() => writes?.finished()}>
        finished
      </button>
    </>
  );
}

let answers: Brick[] = [];
const read = vi.fn(async (): Promise<Brick> => answers.shift() ?? 'dark');

beforeEach(() => {
  resetBricksForTests();
  setBrickReaderForTests(read);
  read.mockClear();
});
afterEach(() => {
  cleanup();
  setBrickReaderForTests(null);
});

describe('a finished liquidity flow drops the bricks held', () => {
  it('a brick read lit is read again when a flow finishes, and the section is still told', async () => {
    answers = ['lit', 'dark'];
    const onFinished = vi.fn();
    render(
      <LpWritesProvider readers={readers()} mode="on" load={async () => fakeLpApi()} gateRpc={unusedGateRpc} onFinished={onFinished}>
        <Probe />
      </LpWritesProvider>,
    );
    await act(async () => {});
    expect(screen.getByTestId('brick')).toHaveTextContent('lit');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'finished' })));
    expect(onFinished).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('brick')).toHaveTextContent('dark');
  });
});
