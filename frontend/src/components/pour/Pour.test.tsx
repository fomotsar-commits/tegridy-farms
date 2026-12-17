// The tank over a form's two boxes. It only ever fills those boxes, so what it must never do is put in
// more than the wallet has, leave the other side behind at a price, or swallow a press that has nothing
// to pour. Each is pressed here the three ways a person can: a finger, a key, and a press with neither
// (a screen reader, voice control).
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { Pour } from './Pour';
import type { PourSide, PourState } from '../../lib/pour/pourMath';

const SOL = 10n ** 9n;
const CORN = 10n ** 6n;
/** 1 CORN = 0.01 SOL: 1 SOL goes with 100 CORN. */
const match = (side: PourSide, amount: bigint) => (side === 'a' ? amount / 10n : amount * 10n);

type Boxes = { a: bigint; b: bigint };

/** A form with only its two boxes; `calls` is everything the tank handed it. */
function mount(o: Partial<PourState> = {}, more: { kept?: { a: number; b: number } } = {}) {
  const calls: Boxes[] = [];
  const onBlocked = vi.fn();
  function Form() {
    const [boxes, setBoxes] = useState<Boxes>({ a: o.a ?? 0n, b: o.b ?? 0n });
    const state: PourState = {
      aDecimals: 9, bDecimals: 6, availableA: 5n * SOL, availableB: 300n * CORN, price: 0.01, linked: true,
      // 300 CORN is worth 3 SOL: the CORN runs out first, though the wallet has 5 SOL.
      mostBoth: { a: 3n * SOL, b: 300n * CORN }, match, ...o, ...boxes,
    };
    return (
      <Pour
        state={state}
        a={{ symbol: 'SOL', amount: `${Number(boxes.a) / 1e9} SOL` }}
        b={{ symbol: 'CORN', amount: `${Number(boxes.b) / 1e6} CORN` }}
        kept={more.kept ?? null}
        onAmounts={(_side, next) => {
          const filled = { ...boxes, ...next };
          calls.push(filled);
          setBoxes(filled);
        }}
        onBlocked={onBlocked}
        testId="tank"
      />
    );
  }
  render(<Form />);
  return { calls, onBlocked, last: () => calls[calls.length - 1] };
}
const tap = (side: PourSide) => screen.getByTestId(`tank-tap-${side}`);
const level = (side: PourSide) => Number(screen.getByTestId('tank').getAttribute(`data-level-${side}`));
const run = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers();
  // Away from 0, so a first press is never taken for the click a finger's own press sends.
  vi.advanceTimersByTime(10_000);
});
afterEach(() => vi.useRealTimers());

/** The two presses that pour for as long as they are held. */
const HELD = [
  ['a finger', (el: HTMLElement) => fireEvent.pointerDown(el, { button: 0, pointerId: 1 }), (el: HTMLElement) => fireEvent.pointerUp(el, { button: 0, pointerId: 1 })],
  ['the space bar', (el: HTMLElement) => fireEvent.keyDown(el, { key: ' ' }), (el: HTMLElement) => fireEvent.keyUp(el, { key: ' ' })],
] as const;

describe('pouring with both sides linked at a price', () => {
  it.each(HELD)('held with %s, both sides rise together at the price, and stop when it is let go', async (_n, down, up) => {
    const { calls, last } = mount();
    down(tap('a'));
    await run(900);
    const while_ = calls.length;
    expect(while_).toBeGreaterThan(3);
    up(tap('a'));
    for (const c of calls) expect(c.b).toBe(match('a', c.a));
    // It rose the whole time, and what is in the boxes is how high the water stands.
    const poured = calls.map((c) => c.a);
    expect([...poured].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0))).toEqual(poured);
    expect(last()!.a).toBeGreaterThan(0n);
    expect(level('a')).toBeCloseTo(Number(last()!.a) / Number(3n * SOL), 2);
    expect(level('a')).toBeCloseTo(level('b'), 2);
    const let_go = calls.length;
    await run(1_000);
    expect(calls).toHaveLength(let_go);
  });

  it.each(['a', 'b'] as const)('held far past full from side %s, it stops at the most both balances allow, and never passes it', async (side) => {
    const { calls, last } = mount();
    fireEvent.pointerDown(tap(side), { button: 0, pointerId: 1 });
    await run(6_000);
    fireEvent.pointerUp(tap(side), { button: 0, pointerId: 1 });
    for (const c of calls) {
      expect(c.a).toBeLessThanOrEqual(3n * SOL);
      expect(c.b).toBeLessThanOrEqual(300n * CORN);
    }
    expect(last()).toEqual({ a: 3n * SOL, b: 300n * CORN });
  });

  it('a press with no finger and no key held pours a tenth of the most, on both sides', () => {
    const { calls } = mount();
    fireEvent.click(tap('b'));
    expect(calls).toEqual([{ a: 300_000_000n, b: 30n * CORN }]);
  });

  it('the level slider sets both sides: half of the most, then all of it, to the last unit', () => {
    const { calls } = mount();
    const slider = within(screen.getByTestId('tank')).getByRole('slider', { name: 'SOL level' });
    fireEvent.change(slider, { target: { value: '50' } });
    expect(calls[0]).toEqual({ a: 1_500_000_000n, b: 150n * CORN });
    fireEvent.change(slider, { target: { value: '100' } });
    expect(calls[1]).toEqual({ a: 3n * SOL, b: 300n * CORN });
    // What a screen reader hears at that level is the amount, not a percent.
    expect(slider).toHaveAttribute('aria-valuetext', '3 SOL');
  });
});

describe('pouring with the two sides apart', () => {
  it('fills the side that is pressed and leaves the other box as it was', async () => {
    const { calls, last } = mount({ linked: false, b: 40n * CORN });
    fireEvent.pointerDown(tap('a'), { button: 0, pointerId: 1 });
    await run(8_000);
    fireEvent.pointerUp(tap('a'), { button: 0, pointerId: 1 });
    expect(calls.length).toBeGreaterThan(3);
    for (const c of calls) expect(c.b).toBe(40n * CORN);
    expect(last()!.a).toBeGreaterThan(0n);
    // Nothing holds this side to the other's price, so its own balance is its only limit.
    for (const c of calls) expect(c.a).toBeLessThanOrEqual(5n * SOL);
  });
});

describe('a side with nothing to pour', () => {
  it.each([
    ['a balance of 0', 0n],
    ['a balance that was not read', null],
  ])('%s: every kind of press tells the form which side, and puts nothing in a box', async (_n, availableB) => {
    const { calls, onBlocked } = mount({ availableB, mostBoth: null });
    const dry = tap('b');
    expect(dry).toHaveAttribute('aria-disabled', 'true');
    expect(dry).toHaveAccessibleName('Hold to pour CORN');
    for (const [i, press] of [
      () => fireEvent.pointerDown(dry, { button: 0, pointerId: 1 }),
      () => fireEvent.keyDown(dry, { key: 'Enter' }),
    ].entries()) {
      press();
      await run(1_500);
      expect(onBlocked).toHaveBeenCalledTimes(i + 1);
      expect(onBlocked).toHaveBeenLastCalledWith('b');
    }
    fireEvent.click(dry);
    expect(onBlocked).toHaveBeenCalledTimes(3);
    expect(calls).toEqual([]);
    expect(screen.queryByTestId('tank-grip-b')).toBeNull();
    // The side that has a balance still pours.
    expect(tap('a')).not.toHaveAttribute('aria-disabled');
  });
});

describe('while a review, the wallet or the network has the form', () => {
  it('there is nothing to press or drag, and the water stands where it was', () => {
    mount({}, { kept: { a: 0.4, b: 0.6 } });
    const tank = screen.getByTestId('tank');
    expect(tank).toHaveAttribute('data-sealed');
    expect(within(tank).queryAllByRole('button')).toEqual([]);
    expect(within(tank).queryAllByRole('slider')).toEqual([]);
    expect([level('a'), level('b')]).toEqual([0.4, 0.6]);
  });
});
