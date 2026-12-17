import { describe, expect, it } from 'vitest';
import { tankEndOf, tankFigures, type TankInput, type TankPool } from './tankTrade';

const pool: TankPool = { poolAddress: 'p', outAmount: 100_000n, quote: { priceImpact: 0.1, reserveIn: 1_000_000n, reserveOut: 1_100_000n, result: { outputAmount: 100_000n } } };
const form = (over: Partial<TankInput> = {}): TankInput => ({ amountIn: 100_000n, own: 'quoted', candidates: [pool], ownBest: pool, split: null, jupiter: true, loading: false, busy: null, ...over });

describe('the trade on the form, as the tank draws it', () => {
  it('pours it all in our pool when our pool takes it, with its own price move', () => {
    const f = tankFigures(form());
    expect(f).toMatchObject({ pool: 'live', route: 'own', stage: 'planned', ownIn: 100_000n, seaIn: null, undecided: false });
    expect(f.move).toBeCloseTo(0.21, 10);
  });
  it('splits it between our pool and the sea, and measures our part alone', () => {
    const f = tankFigures(form({ ownBest: null, split: { pool, ownIn: 60_000n, ownOut: 60_000n, otherIn: 40_000n } }));
    expect(f).toMatchObject({ route: 'split', ownIn: 60_000n, seaIn: 40_000n });
    expect(f.move).toBeCloseTo(1.06 * (1_100_000 / 1_040_000) - 1, 10);
  });
  it('sends it all to the sea when Jupiter takes it, and then says no move of ours', () => {
    expect(tankFigures(form({ ownBest: null }))).toMatchObject({ pool: 'live', route: 'sea', move: null, ownIn: null, seaIn: 100_000n });
    expect(tankFigures(form({ ownBest: null, own: 'absent', candidates: [] }))).toMatchObject({ pool: 'none', route: 'sea' });
  });
  it('never calls a pool it could not read "none"', () => {
    expect(tankFigures(form({ ownBest: null, own: 'error', candidates: [] })).pool).toBe('unread');
    expect(tankFigures(form({ amountIn: null, own: 'error', candidates: [], ownBest: null }))).toMatchObject({ pool: 'unread', stage: 'empty', route: 'none' });
  });
  it('lets the water follow an amount nobody has routed yet, and says it is undecided', () => {
    expect(tankFigures(form({ ownBest: null, jupiter: false, loading: true }))).toMatchObject({ route: 'own', undecided: true, ownIn: null });
    expect(tankFigures(form({ ownBest: null, jupiter: false, loading: true, candidates: [], own: 'pending' }))).toMatchObject({ route: 'none', move: null });
  });
  it('plans nothing when nobody quotes it', () => {
    expect(tankFigures(form({ ownBest: null, jupiter: false, candidates: [], own: 'absent' })).stage).toBe('empty');
  });
  it('keeps a pressed trade pressed, whichever route it is on', () => {
    expect(tankFigures(form({ busy: 'asking' })).stage).toBe('asking');
    expect(tankFigures(form({ ownBest: null, busy: 'sent' })).stage).toBe('sent');
  });
});

describe('how a press ended', () => {
  it('is landed only when the chain confirmed it', () => {
    expect(tankEndOf('confirmed', 'sig')).toBe('landed');
    for (const s of ['reverted', 'expired', 'unknown', 'not-sent', 'anything new']) expect(tankEndOf(s, 'sig'), s).not.toBe('landed');
    expect(tankEndOf('unknown', 'sig')).toBe('unknown');
    expect(tankEndOf('reverted', 'sig')).toBe('refused');
  });
});
