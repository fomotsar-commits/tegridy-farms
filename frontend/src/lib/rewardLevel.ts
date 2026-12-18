import { useSyncExternalStore } from 'react';

// How much of a pool's reward is still to be paid, for its page's big word, which is filled that far
// (components/ui/FillWord.tsx). Published by the card that read the pool, per room, in memory, as the
// staircase's pick is (lib/ladderPick.ts): this file imports no chain code.

export interface RewardLevel {
  /** The share still to be paid, 0 to 1. */
  left: number;
  /** What it is a share of, and until when, in words. */
  text: string;
}

const levels = new Map<string, RewardLevel>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Null: not read, or the card is gone. The word then stands whole, as it does with no level at all. */
export function publishRewardLevel(roomId: string, level: RewardLevel | null): void {
  const was = levels.get(roomId) ?? null;
  if (was === level || (was && level && was.left === level.left && was.text === level.text)) return;
  if (level) levels.set(roomId, level);
  else levels.delete(roomId);
  listeners.forEach((l) => l());
}

export function useRewardLevel(roomId: string): RewardLevel | null {
  return useSyncExternalStore(subscribe, () => levels.get(roomId) ?? null, () => null);
}

/**
 * The window's end, as a day. With its year whenever that is not this year: a 4-year window read on
 * 17 Dec 2026 ends "16 Dec 2030", and "until 16 Dec" would read as yesterday.
 */
const day = (secs: number, nowSecs: number): string => {
  const end = new Date(secs * 1000);
  const other = end.getFullYear() !== new Date(nowSecs * 1000).getFullYear();
  return end.toLocaleDateString(undefined, other ? { year: 'numeric', month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric' });
};
/** "8%": whole percents, and never "0%" while some is left. */
export const shareText = (left: number): string => (left > 0 && left < 0.01 ? 'Under 1%' : `${Math.round(left * 100)}%`);

/** Half a percent at a time: the cards read the clock every second, and the word has no use for that. */
const step = (share: number) => Math.ceil(share * 200) / 200;

/**
 * The lock ladder's: of every reward it was ever set to pay, what the running window still has to pay.
 * `emitted` is the chain's count up to `updatedAt`; the rest of the window is the rate over the time left.
 */
export function ladderRewardLevel(
  p: { rewardRate: bigint; periodFinish: bigint; lastUpdateTime: bigint; rewardsEmitted: bigint },
  nowSecs: number,
): RewardLevel | null {
  if (p.rewardRate <= 0n) return null;
  const end = Number(p.periodFinish);
  const left = Number(p.rewardRate) * Math.max(0, end - nowSecs);
  const all = Number(p.rewardsEmitted) + Number(p.rewardRate) * Math.max(0, end - Number(p.lastUpdateTime));
  if (!(all > 0)) return null;
  const share = step(Math.min(1, left / all));
  return share > 0 ? { left: share, text: `${shareText(share)} of its rewards are left, until ${day(end, nowSecs)}.` } : { left: 0, text: 'Its rewards have all been paid out.' };
}

/** An EVM pool's: how much of the window its last funding opened is still ahead. */
export function windowRewardLevel(p: { rateRaw: bigint | null; finishSecs: bigint | null; durationSecs: bigint | null }, nowSecs: number): RewardLevel | null {
  if (p.rateRaw === null || p.finishSecs === null || p.durationSecs === null) return null;
  if (p.rateRaw <= 0n || p.finishSecs <= 0n || p.durationSecs <= 0n) return null;
  const end = Number(p.finishSecs);
  const share = step(Math.max(0, Math.min(1, (end - nowSecs) / Number(p.durationSecs))));
  return share > 0 ? { left: share, text: `${shareText(share)} of this round's rewards are left, until ${day(end, nowSecs)}.` } : { left: 0, text: 'This round of rewards has ended.' };
}
