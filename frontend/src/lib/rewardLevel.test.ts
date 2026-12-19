import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ladderRewardLevel, publishRewardLevel, shareText, useRewardLevel, windowRewardLevel } from './rewardLevel';

const NOW = 1_800_000_000;
afterEach(() => publishRewardLevel('bayla', null));

describe('what is left of a pool’s rewards', () => {
  it('is the ladder’s rate over the time left, out of all it was ever set to pay', () => {
    // 700 paid up to the last count, 10 a second for 30 more seconds at that count, 20 of them still to come.
    const l = ladderRewardLevel({ rewardRate: 10n, rewardsEmitted: 700n, lastUpdateTime: BigInt(NOW - 10), periodFinish: BigInt(NOW + 20) }, NOW)!;
    expect(l.left).toBe(0.2);
    expect(l.text).toMatch(/^20% of its rewards are left, until /);
  });
  it('is nothing once the window closed, and not known when none was ever set', () => {
    const over = { rewardRate: 10n, rewardsEmitted: 700n, lastUpdateTime: BigInt(NOW - 5), periodFinish: BigInt(NOW - 1) };
    expect(ladderRewardLevel(over, NOW)).toEqual({ left: 0, text: 'Its rewards have all been paid out.' });
    expect(ladderRewardLevel({ ...over, rewardRate: 0n }, NOW)).toBeNull();
  });
  it('is the window still ahead for an EVM pool, and never read from a figure that was not read', () => {
    const p = { rateRaw: 5n, finishSecs: BigInt(NOW + 25), durationSecs: 100n };
    expect(windowRewardLevel(p, NOW)!.left).toBe(0.25);
    expect(windowRewardLevel({ ...p, finishSecs: BigInt(NOW - 1) }, NOW)!.left).toBe(0);
    for (const k of ['rateRaw', 'finishSecs', 'durationSecs'] as const) {
      expect(windowRewardLevel({ ...p, [k]: null }, NOW), k).toBeNull();
      expect(windowRewardLevel({ ...p, [k]: 0n }, NOW), k).toBeNull();
    }
  });
  it('names the end’s year when it is not this year: "until 16 Dec" read on 17 Dec is yesterday', () => {
    // btrumpet, as funded 2026-12-17T16:14:52Z: 79,274 raw a second for 4 years, read the next hour.
    const now = Date.parse('2026-12-17T17:00:00Z') / 1000;
    const start = Date.parse('2026-12-17T16:14:52Z') / 1000;
    const finish = Date.parse('2030-12-16T16:14:52Z') / 1000;
    const far = ladderRewardLevel({ rewardRate: 79_274n, rewardsEmitted: 0n, lastUpdateTime: BigInt(start), periodFinish: BigInt(finish) }, now)!;
    expect(far.text).toMatch(/until .*2030/);
    expect(windowRewardLevel({ rateRaw: 5n, finishSecs: BigInt(finish), durationSecs: BigInt(finish - start) }, now)!.text).toMatch(/until .*2030/);
    // A window ending this year keeps its short form.
    const near = ladderRewardLevel({ rewardRate: 10n, rewardsEmitted: 0n, lastUpdateTime: BigInt(now), periodFinish: BigInt(Date.parse('2026-12-23T15:32:16Z') / 1000) }, now)!;
    expect(near.text).not.toMatch(/2026/);
  });
  it('never says 0% while some is left', () => {
    expect([0.001, 0.08, 1].map(shareText)).toEqual(['Under 1%', '8%', '100%']);
  });
  it('reaches its own room, and is not told twice of the same level', () => {
    let renders = 0;
    const { result } = renderHook(() => { renders += 1; return useRewardLevel('bayla'); });
    act(() => publishRewardLevel('soy', { left: 0.5, text: 'x' }));
    expect(result.current).toBeNull();
    act(() => publishRewardLevel('bayla', { left: 0.5, text: 'x' }));
    expect(result.current?.left).toBe(0.5);
    const at = renders;
    act(() => publishRewardLevel('bayla', { left: 0.5, text: 'x' }));
    expect(renders).toBe(at);
    act(() => publishRewardLevel('soy', null));
  });
});
